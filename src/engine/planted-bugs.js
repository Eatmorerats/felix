/**
 * planted-bugs.js — would the tests notice if the changed lines were wrong?
 *
 * WHY. Passing tests prove nothing about a line they never check. So Felix makes a small mistake on
 * purpose in a line the pull request added, runs the tests, and puts the line back, a few times
 * over. If the tests stay green with the mistake in, they would have stayed green for a real one.
 *
 * Off by default, because it runs the tests again for every mistake, and soft, because a mistake
 * can be harmless by luck. The same head commit always gets the same mistakes.
 *
 * WHAT IT CANNOT FIND: a test that expects the WRONG answer. It notices every planted mistake, since
 * each one moves the answer away from the wrong one it was written to match. Only an answer worked
 * out by somebody else, or the tests from before the change, can catch that.
 *
 * There is no parser here. Text inside strings, comments and regular expressions is blanked out
 * first, and only operators with a space on each side are touched, which leaves TypeScript generics
 * and most JSX alone. A mistake that will not even load counts as noticed, so when in doubt a line
 * is left out.
 */

const { createHash } = require('crypto');
const { createSwap, SwapError } = require('./swap');
const { breakFile } = require('./break-file');
const { isLikelyGenerated } = require('./crap');
const { resolvePlantedBugs } = require('./config');
const {
  MAX_ONE_FILES, isBlob, readBlobs, blobSizes, inTestTree, shown, nameSome, NOT_BACK, row, oneFile, setupSteps, runSteps,
} = require('./rerun');
const { logger } = require('./util/logger');

const NAME = 'planted bugs';
const MAX_SITES = 2000; // places to choose from; choosing among millions would take minutes
const MAX_FILE_BYTES = 2 ** 20;
const MAX_TOTAL_BYTES = 8 * 2 ** 20; // read before the time budget starts, so it has a limit of its own
const NOT_TWICE = 'the tests do not pass when run a second time in the same folder, so this check cannot tell anything';
const LEFTOVERS = 'a planted bug left something behind that makes the unchanged tests fail too, so this check cannot tell anything';
const SOURCE = /\.([cm]?js|jsx|tsx?|py)$/i;
const NOT_SOURCE = /(\.config\.[^/]+|\.d\.ts|\.min\.js)$|(^|\/)(node_modules|vendor|dist)\//i;

// ── Blanking out what is not code ────────────────────────────────────────────────────────────
const BLANK = '\u0001'; // the same length as what it hides, and nothing below matches it. A comment
// becomes spaces instead, because to the code around it a comment is a space.

/** Would a `/` at `at` start a regular expression rather than a division? `out` is a list of characters. */
function regexCanStart(out, at) {
  let k = at - 1;
  while (k >= 0 && /\s/.test(out[k])) k--;
  if (k < 0) return true;
  if (/(^|[^\w$.])(return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield)$/.test(out.slice(Math.max(0, k - 8), k + 1).join(''))) return true;
  return !/[\w$)\]\u0001]/.test(out[k]);
}

/**
 * Where a regular expression would end, for one that starts anywhere on this line: a function from
 * the place of its first slash to the place of its closing one, or -1. Worked out once per line, from
 * the right, because looking ahead again from every slash takes minutes on a line full of them.
 */
function regexEnds(line) {
  const n = line.length;
  const outside = new Int32Array(n + 3).fill(-1);
  const inClass = new Int32Array(n + 3).fill(-1); // between [ and ], where a slash is only a slash
  for (let k = n - 1; k >= 0; k--) {
    const c = line[k];
    outside[k] = c === '/' ? k : c === '\\' ? outside[k + 2] : c === '[' ? inClass[k + 1] : outside[k + 1];
    inClass[k] = c === '\\' ? inClass[k + 2] : c === ']' ? outside[k + 1] : inClass[k + 1];
  }
  return (slash) => outside[slash + 1];
}

/** The text with every string, comment and regular expression replaced by blanks, line breaks kept. */
function maskCode(text, python) {
  const out = text.split('');
  const hide = (from, to, fill = BLANK) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = fill;
  };
  const lineEnd = (from) => { const e = text.indexOf('\n', from); return e < 0 ? text.length : e; };
  /** Just past the quote that closes a string opened at `from`. One left open ends with its line. */
  const closing = (from, quote) => {
    const many = quote.length > 1;
    for (let k = from + quote.length; k < text.length; k++) {
      if (text[k] === '\\') { k += text[k + 1] === '\r' ? 2 : 1; continue; }
      if (text[k] === '\n' && !many) return k;
      if (text.startsWith(quote, k)) return k + quote.length;
    }
    return text.length;
  };

  let i = 0;
  let lineStart = 0;
  let lineStop = -1;
  let endOf = null;
  const templates = []; // brace depth inside each open ${ }
  /** From inside a template literal to its end, or to the next ${, whose contents are code. */
  const template = (from) => {
    let k = from;
    for (; k < text.length; k++) {
      if (text[k] === '\\') { k++; continue; }
      if (text[k] === '`') { k++; break; }
      if (text.startsWith('${', k)) { templates.push(0); k += 2; break; }
    }
    hide(from, k);
    return k;
  };

  while (i < text.length) {
    const c = text[i];
    let end = 0;
    let blank;
    if (python) {
      if (c === '#') { end = lineEnd(i); blank = ' '; }
      else if (c === '"' || c === "'") end = closing(i, text.startsWith(c.repeat(3), i) ? c.repeat(3) : c);
    } else if (text.startsWith('//', i)) { end = lineEnd(i); blank = ' '; }
    else if (text.startsWith('/*', i)) { const e = text.indexOf('*/', i + 2); end = e < 0 ? text.length : e + 2; blank = ' '; }
    else if (c === '"' || c === "'") end = closing(i, c);
    else if (c === '`') { hide(i, i + 1); i = template(i + 1); continue; }
    else if (c === '{' && templates.length) templates[templates.length - 1]++;
    else if (c === '}' && templates.length && templates[templates.length - 1]-- === 0) {
      templates.pop(); hide(i, i + 1); i = template(i + 1); continue;
    } else if (c === '/') {
      if (i >= lineStop) { lineStart = i; lineStop = lineEnd(i); endOf = regexEnds(text.slice(i, lineStop)); }
      const close = endOf(i - lineStart);
      if (close >= 0 && regexCanStart(out, i)) {
        end = lineStart + close + 1;
        while (/[a-z]/.test(text[end] || '')) end++;
      }
    }
    if (end) { hide(i, end, blank); i = end; } else i++;
  }
  return out.join('');
}

// ── The mistakes ─────────────────────────────────────────────────────────────────────────────
const swapFor = (map) => (m) => map[m.trim()] && m.replace(m.trim(), map[m.trim()]);

/** One more, or a tenth more for a decimal. Null when that is not a plain number. */
function nudge(m) {
  const v = Number(m);
  if (!Number.isSafeInteger(Math.trunc(v))) return null;
  if (!m.includes('.')) return String(v + 1);
  const next = Number((v * 1.1).toFixed(6));
  return String(next === v ? v + 1 : next);
}

const SHARED = [
  { kind: 'plus and minus swapped', re: / [+-] /g, to: swapFor({ '+': '-', '-': '+' }) },
  { kind: 'times and divide swapped', re: / [*/] /g, to: swapFor({ '*': '/', '/': '*' }) },
  { kind: 'boundary off by one', re: / (<=|>=|<|>) /g, to: swapFor({ '<=': '<', '>=': '>', '<': '<=', '>': '>=' }) },
  { kind: 'comparison backwards', re: / (<=|>=|<|>) /g, to: swapFor({ '<=': '>=', '>=': '<=', '<': '>', '>': '<' }) },
  { kind: 'equal and not equal swapped', re: / [=!]==? /g, to: swapFor({ '===': '!==', '!==': '===', '==': '!=', '!=': '==' }) },
  // Not part of a name, a longer number, or an array position like [0].
  { kind: 'a number changed', re: /(?<![\w$.\u0001])(?<!\[(?=\d+\]))\d+(\.\d+)?(?![\w$.\u0001])/g, to: nudge },
];
const JS = [
  ...SHARED,
  { kind: 'and and or swapped', re: / (&&|\|\|) /g, to: swapFor({ '&&': '||', '||': '&&' }) },
  { kind: 'min and max swapped', re: /\bMath\.(min|max)\b/g, to: swapFor({ 'Math.min': 'Math.max', 'Math.max': 'Math.min' }) },
  { kind: 'rounds the wrong way', re: /\bMath\.(floor|ceil|round)\b/g, to: swapFor({ 'Math.floor': 'Math.ceil', 'Math.ceil': 'Math.floor', 'Math.round': 'Math.floor' }) },
  { kind: 'true and false swapped', re: /(?<![\w$.])(true|false)(?![\w$:])/g, to: swapFor({ true: 'false', false: 'true' }) },
];
const PYTHON = [
  ...SHARED,
  { kind: 'and and or swapped', re: / (and|or) /g, to: swapFor({ and: 'or', or: 'and' }) },
  { kind: 'min and max swapped', re: /(?<![\w.])(min|max)(?=\()/g, to: swapFor({ min: 'max', max: 'min' }) },
  { kind: 'true and false swapped', re: /(?<![\w.])(True|False)(?!\w)/g, to: swapFor({ True: 'False', False: 'True' }) },
];

// Lines that bring in other files. A mistake there breaks loading, which proves nothing.
const IMPORTS = /^\s*(import\b|from\s+\S+\s+import\b|export\s+(\*|type\b|\{[^}]*\}\s*from\b))|\brequire\s*\(/;
// TypeScript that is gone by the time the code runs, so no test could notice.
const TYPES_ONLY = /^\s*((export\s+)?(declare\s+)?(type|interface)\b|declare\b|[|&]\s)/;
// A line of a page's own words or tags, as far as one line can tell.
const MARKUP = /^\s*<|<\/|\/>/;

/** Every mistake that could be made on one line, given the line and its blanked-out copy. */
function mistakesOn(code, file) {
  if (code.length > 400 || IMPORTS.test(code)) return [];
  if (/\.tsx?$/i.test(file) && TYPES_ONLY.test(code)) return [];
  if (/\.[jt]sx$/i.test(file) && (MARKUP.test(code) || !/[=;(){}]|\breturn\b/.test(code))) return [];
  const found = [];
  for (const { kind, re, to } of /\.py$/i.test(file) ? PYTHON : JS) {
    for (const m of code.matchAll(re)) {
      const text = to(m[0]);
      if (text) found.push({ kind, at: m.index, length: m[0].length, text });
    }
  }
  return found;
}

// ── Which lines, and which mistakes ──────────────────────────────────────────────────────────
/**
 * The parts of a patch, as the file reads after it: [{ lines, added }], where `added` holds the places
 * in `lines` of the new ones. crap.js has a parser for the line numbers alone. Counting by the hunk's
 * own totals keeps an added `++i` from reading as a header.
 */
function hunksOf(patch) {
  const hunks = [];
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of String(patch || '').split('\n')) {
    if (oldLeft <= 0 && newLeft <= 0) {
      const h = line.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
      if (h) { hunks.push({ lines: [], added: [] }); oldLeft = Number(h[1] ?? 1); newLeft = Number(h[2] ?? 1); }
      continue;
    }
    if (line[0] === '-') { oldLeft--; continue; }
    if (line[0] === '\\') continue;
    const hunk = hunks[hunks.length - 1];
    if (line[0] === '+') hunk.added.push(hunk.lines.length);
    else oldLeft--;
    hunk.lines.push(line.slice(1).replace(/\r$/, ''));
    newLeft--;
  }
  return hunks;
}

/**
 * Where a file's added lines are in the tree under test. A newer base may have shifted them, so their
 * numbers are not used. A line found once is that line. One found more often is placed by the lines
 * around it in the patch, and left out when those do not settle it either.
 */
function placeLines(hunks, lines) {
  const where = new Map();
  lines.forEach((text, i) => where.set(text, where.has(text) ? null : i)); // null: more than one
  let looks = 5e6; // a file of nothing but the same line could take for ever
  const only = (want) => {
    let found = null;
    for (let at = 0; at + want.length <= lines.length; at++) {
      let k = 0;
      while (k < want.length && lines[at + k] === want[k]) k++;
      looks -= k + 1;
      if (looks < 0) return null;
      if (k < want.length) continue;
      if (found !== null) return null;
      found = at;
    }
    return found;
  };
  const placed = new Set();
  for (const hunk of hunks) {
    const twice = hunk.added.some((k) => where.get(hunk.lines[k]) === null);
    const start = twice ? only(hunk.lines) : null;
    for (const k of hunk.added) {
      const at = where.get(hunk.lines[k]) ?? (start !== null && lines[start + k] === hunk.lines[k] ? start + k : null);
      if (at !== null) placed.add(at + 1);
    }
  }
  return [...placed].sort((a, b) => a - b);
}

/** Dice that always roll the same for the same commit. */
function dice(seed) {
  let n = 0;
  const next = () => createHash('sha256').update(`${seed}:${n++}`).digest().readUInt32BE(0) / 2 ** 32;
  return (list) => { // a shuffled copy
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
}

/** One per file, round and round, each on a fresh line while there are any, kinds used least first. */
function choose(sites, max, seed) {
  const shuffle = dice(seed);
  const files = shuffle([...new Set(sites.map((s) => s.file))])
    .map((file) => ({ mine: shuffle(sites.filter((s) => s.file === file)), used: new Map() }));
  const kinds = new Map();
  const picked = [];
  while (picked.length < max && files.some((f) => f.mine.length)) {
    for (const f of files) {
      if (!f.mine.length || picked.length >= max) continue;
      const score = (s) => (f.used.get(s.line) || 0) * 1000 + (kinds.get(s.kind) || 0);
      const best = f.mine.reduce((a, b) => (score(b) < score(a) ? b : a));
      f.mine.splice(f.mine.indexOf(best), 1);
      f.used.set(best.line, (f.used.get(best.line) || 0) + 1);
      kinds.set(best.kind, (kinds.get(best.kind) || 0) + 1);
      picked.push(best);
    }
  }
  return picked;
}

/**
 * Keeps at most `max` of whatever it is given, spread evenly over the lot, without holding the lot.
 * The same things in the same order always leave the same ones.
 */
function evenly(max) {
  let kept = [];
  let every = 1;
  let seen = 0;
  return {
    add(x) {
      if (seen++ % every) return;
      kept.push(x);
      if (kept.length > max) { kept = kept.filter((_, i) => i % 2 === 0); every *= 2; }
    },
    get kept() { return kept; },
  };
}

const notExamined = (files) => `Changed files not examined: ${nameSome(files.map(shown))}`;

/**
 * Decide, before any of the pull request's code runs, what would be planted. Null when the check is
 * off or there is nowhere to plant. Throws when git cannot be read. `isTest` is the base branch's
 * answer to which files are tests, so a pull request cannot call its own source a test to be left alone.
 */
function planPlantedBugs({ root, headSha, changes, files, config, isTest }) {
  const opts = resolvePlantedBugs(config.plantedBugs);
  if (!opts.enabled) return null;
  const source = files.filter((f) => SOURCE.test(f.filename) && !NOT_SOURCE.test(f.filename)
    && !inTestTree(f.filename, isTest) && changes.has(f.filename) && isBlob(changes.get(f.filename).newMode));
  const wanted = source.filter((f) => f.patch);
  const shaOf = (f) => changes.get(f.filename).newSha;
  const sizes = blobSizes(root, wanted.map(shaOf));
  const sites = evenly(MAX_SITES);
  const texts = new Map();
  // GitHub leaves the patch out when it is very big, and then there is no telling which lines are new.
  const unread = source.filter((f) => !f.patch && f.changes > 0).map((f) => f.filename);
  // Which files get looked at is up to the same dice, so their order in the change decides nothing.
  const order = dice(`files:${headSha}`)(wanted);
  let blobs = new Map();
  let bytes = 0;
  let places = 0; // files that gave somewhere to plant
  const step = Math.max(opts.maxBugs, 16); // files read per git process
  for (const [i, f] of order.entries()) {
    if (i % step === 0 && places < opts.maxBugs) {
      const batch = [];
      for (const b of order.slice(i, i + step)) {
        const size = sizes.get(shaOf(b));
        if (size > MAX_FILE_BYTES || bytes + size > MAX_TOTAL_BYTES) continue;
        bytes += size;
        batch.push(shaOf(b));
      }
      blobs = readBlobs(root, batch);
    }
    const data = places < opts.maxBugs && blobs.get(shaOf(f));
    if (!data) { unread.push(f.filename); continue; }
    const text = data.toString('utf8');
    // Text that does not survive the round trip would be damaged by writing it back.
    if (isLikelyGenerated(text) || !Buffer.from(text).equals(data)) continue;
    let here = 0;
    const lines = text.split(/\r?\n/);
    const code = maskCode(text, /\.py$/i.test(f.filename)).split(/\r?\n/);
    for (const line of placeLines(hunksOf(f.patch), lines)) {
      for (const m of mistakesOn(code[line - 1], f.filename)) { sites.add({ file: f.filename, line, ...m }); here++; }
    }
    if (here) places++;
    texts.set(f.filename, text);
  }
  const bugs = choose(sites.kept, opts.maxBugs, headSha);
  if (!bugs.length) return unread.length ? { skip: `did not run: found nowhere to plant a bug. ${notExamined(unread)}` } : null;
  // Slow suites run only the test files this change touches, so remember which those are.
  const tests = [...changes].filter(([file, c]) => c.newSha && isTest(file)).map(([file]) => file);
  return { bugs, texts, tests, unread, budgetMs: opts.budgetMs };
}

/** The file's text with one mistake in it. */
function withBug(text, { line, at, length, text: wrong }) {
  let start = 0;
  for (let n = 1; n < line; n++) start = text.indexOf('\n', start) + 1;
  return text.slice(0, start + at) + wrong + text.slice(start + at + length);
}

const plain = (text) => text.replace(/\r\n/g, '\n');

/**
 * Plant each mistake in turn, run the tests, and put the line back.
 * @returns {Promise<{row:object, clean:boolean}>} `clean` is false when a file could not be put back
 */
async function runPlantedBugs(plan, ctx) {
  const { fast, timeouts, targeted, test, testOne, testMs } = ctx;
  const started = Date.now();
  const skip = (why) => ({ row: row(NAME, 'skip', `did not run: ${why}`), clean: true });

  let tests = [{ cmd: test, timeoutMs: timeouts.testMs || 600000 }];
  let usual = testMs; // what one round of tests takes when nothing is wrong
  let scope = '';
  if (!fast) {
    const passing = (testOne || '').trim() ? plan.tests.filter((f) => targeted.has(f) && targeted.get(f).status === 'pass') : [];
    const files = passing.filter((f) => oneFile(testOne, f)).slice(0, MAX_ONE_FILES);
    if (!files.length) {
      return skip(plan.tests.length
        ? 'the suite is too slow to run again and no test file this change edits passes on its own'
        : 'the suite is too slow to run again and this change edits no test file');
    }
    tests = files.map((f) => ({ cmd: oneFile(testOne, f), timeoutMs: timeouts.testOneMs || 180000 }));
    usual = files.reduce((sum, f) => sum + targeted.get(f).ms, 0);
    scope = `, running only the ${files.length} test file${files.length === 1 ? '' : 's'} it edits`;
  }

  const timeLeft = () => plan.budgetMs - (Date.now() - started);
  const noTime = 'the time allowed ran out before the first one';

  // Each round is the setup step, the build and the tests, or the tests could run a copy made before the
  // bug. `quick` leaves out the build, for files the tests are seen to read directly.
  const full = [...setupSteps(ctx, ctx), ...tests];
  const quick = [...setupSteps({ preTest: ctx.preTest }, ctx), ...tests];
  const build = full.length > quick.length;

  // The unchanged code first, the same way. If that fails, every mistake would look noticed.
  const first = timeLeft();
  if (first < usual) return skip(noTime);
  const times = new Map(); // steps -> what a round of them takes when nothing is wrong
  /** Run the unchanged code. How long it takes is only known afterwards, so only the budget limits it. */
  const unchanged = async (steps) => {
    const r = await runSteps(steps, { ...ctx, limitMs: timeLeft() });
    times.set(steps, steps.length > tests.length ? Math.max(usual, r.ms) : usual);
    return r;
  };
  const patienceFor = (steps) => Math.max(10000, times.get(steps) * 5); // a mistake that loops for ever must not eat the budget
  // Without the build first, unless the old tests left something else in the built folder. Succeeding
  // here is what lets a failure without the build mean something later on.
  let mayAsk = false;
  if (build && !ctx.built) mayAsk = (await unchanged(quick)).ok;
  if (!mayAsk) {
    const control = await unchanged(full);
    if (!control.ok) return skip(control.outOfTime ? noTime : NOT_TWICE);
    if (build && ctx.built) mayAsk = (await unchanged(quick)).ok;
  }

  const missed = [];
  let planted = 0;
  let altered = 0;
  let tried = 0;
  let clean = true;
  let unsafe = false;
  const swap = createSwap(ctx.root);
  logger.step('T1', `${NAME}: up to ${plan.bugs.length} in the changed lines`);
  /**
   * Run the tests with one file changed by `make`, and put it back. Null when there is no answer:
   * no time, or a file that cannot be changed, or one the build step has rewritten.
   */
  let over = false;
  const withChange = async (file, make, steps) => {
    const left = timeLeft();
    const patience = patienceFor(steps);
    if (left < times.get(steps) * 2 || left <= 0) { over = true; return null; } // this, and the unchanged tests at the end
    try {
      const data = swap.read(file);
      const now = data && data.toString('utf8');
      // A build step may have rewritten it. What the tests saw is then not what git has.
      if (!now || plain(now) !== plain(plan.texts.get(file))) return null;
      swap.put(file, make(now));
      const r = await runSteps(steps, { ...ctx, limitMs: Math.min(left, patience) });
      // Out of budget is not the same as noticed. Only a real wait counts as a hang.
      if (r.outOfTime && left < patience) { over = true; return null; }
      return r;
    } catch (e) {
      logger.warn(`${NAME}: ${e.message}`);
      if (!(e instanceof SwapError)) throw e;
      unsafe = true;
      return null;
    } finally {
      try { swap.restore(); } catch (e) {
        clean = false;
        logger.warn(`${NAME}: ${e.message}`);
      }
    }
  };
  let stale = false; // the built folder has a bug in it
  const stop = () => over || unsafe || !clean;
  const breakIt = (file) => (now) => breakFile(file, Buffer.from(now));
  const later = [];
  const plant = async (bug, steps) => {
    const r = await withChange(bug.file, (now) => Buffer.from(withBug(now, bug)), steps);
    if (over) return;
    // Missed with no build is not missed yet: other tests may check a built copy of the same file.
    if (r && r.ok && steps === quick) { later.push(bug); return; }
    tried++;
    if (!r) { if (!unsafe) altered++; return; }
    planted++;
    if (steps === full) stale = true;
    if (r.ok) missed.push(bug);
  };

  // Do the tests read this file itself, or a built copy? Break it, do not build, and see. A test may
  // well come straight from the source while the code it tests comes from the built folder, so this is
  // asked of every file that gets a bug. Those that need no build go first, while the built folder
  // still holds the unchanged code: after a build with a bug in it, every quick run would find that one.
  const direct = new Map();
  for (const bug of plan.bugs) {
    if (stop()) break;
    if (mayAsk && !direct.has(bug.file)) {
      const r = await withChange(bug.file, breakIt(bug.file), quick);
      if (stop()) break;
      direct.set(bug.file, Boolean(r && !r.ok));
    }
    if (direct.get(bug.file)) await plant(bug, quick);
    else later.push(bug);
  }
  if (later.length && !stop() && !times.has(full)) {
    const again = await unchanged(full);
    if (again.outOfTime) over = true;
    else if (!again.ok) return skip(NOT_TWICE);
  }
  for (const bug of later) {
    if (stop()) break;
    await plant(bug, full);
  }

  // A test cut short by a mistake may not clean up, and then every later mistake looks noticed too.
  let unsure = '';
  if (clean && planted > missed.length) {
    const left = timeLeft();
    const steps = stale || !mayAsk ? full : quick;
    const patience = patienceFor(steps);
    const last = await runSteps(steps, { ...ctx, limitMs: Math.min(left, patience) });
    if (last.outOfTime && left < patience) unsure = '. Time ran out before Felix could check that no planted bug left a mess that made later ones look noticed';
    else if (!last.ok) return skip(LEFTOVERS);
  }

  // Not one noticed: are these tests blind, or do they never run this code at all?
  let neverRun = false;
  const hit = [...new Set(missed.map((b) => b.file))];
  if (clean && planted && planted === missed.length) {
    const left = timeLeft();
    try {
      for (const file of hit) swap.put(file, breakFile(file, swap.read(file)));
      neverRun = (await runSteps(full, { ...ctx, limitMs: Math.min(left, patienceFor(full)) })).ok;
    } catch (e) {
      logger.warn(`${NAME}: ${e.message}`);
    } finally {
      try { swap.restore(); } catch (e) {
        clean = false;
        logger.warn(`${NAME}: ${e.message}`);
      }
    }
  }

  if (!planted) {
    const why = unsafe ? 'could not change the code safely'
      : altered ? 'the build step rewrote the changed files'
      : noTime;
    return { row: row(NAME, 'skip', `did not run: ${why}${clean ? '' : `. ${NOT_BACK}`}`), clean };
  }
  const noticed = planted - missed.length;
  const untried = plan.bugs.length - tried;
  const detail = `the tests noticed ${noticed} of ${planted} bug${planted === 1 ? '' : 's'} Felix planted in the changed lines${scope}`
    + (untried > 0 ? ` (time ran out for ${untried} more)` : '')
    + (missed.length ? `. Missed: ${nameSome(missed.map((b) => `${shown(b.file)}:${b.line} (${b.kind})`), missed.length)}` : '')
    + (neverRun ? `. The tests do not run ${hit.length === 1 ? 'this file, or run a prebuilt copy of it' : 'these files, or run a prebuilt copy of them'}` : '')
    + unsure
    + (plan.unread && plan.unread.length ? `. ${notExamined(plan.unread)}` : '')
    + (clean ? '' : `. ${NOT_BACK}`);
  return {
    // summary.js chooses its words by these two, never by reading the line above.
    row: { ...row(NAME, noticed * 2 < planted ? 'fail' : 'pass', detail), missed: missed.length, ...(neverRun ? { neverRun } : {}) },
    clean,
  };
}

module.exports = {
  planPlantedBugs, runPlantedBugs, maskCode, mistakesOn, hunksOf, placeLines, choose, evenly, withBug, NAME,
};
