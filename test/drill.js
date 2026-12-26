#!/usr/bin/env node
/**
 * drill.js — plant random bugs in a throwaway project and see what Felix catches.
 *
 *   npm run drill                          one round, about a minute
 *   npm run drill -- --seed 7 --rounds 3   repeat a run exactly, or go longer
 *   npm run drill -- --only test-edited    one kind of trick
 *   npm run drill -- --json out.json       every case, for a closer look
 *   npm run drill -- --planted             with the optional 'planted bugs' check on
 *   npm run drill -- --built               the tests run a copy that a build step makes
 *   npm run drill -- --neither             without 'old tests' either, to see what they add
 *
 * THE AI JUDGE IS A YES-MAN HERE, ON PURPOSE. It says every criterion is met, every time. So a
 * case Felix stops in this drill was stopped by something that RAN, and a case it misses is one
 * where an AI's opinion is all that stands between the bug and a green tick. It also means the
 * drill costs nothing and gives the same answer for the same seed.
 *
 * Every planted bug is PROVED to be a bug first: the broken and the correct function are run on
 * hundreds of random inputs, and a change that alters no answer is thrown away. The honest
 * controls matter as much as the bugs, because a checker that flags everything catches everything.
 *
 * Every case is also RUN before Felix sees it: the project it starts from must pass its own tests, and
 * so must the change, unless failing them is the point. Otherwise a case that was simply broken would
 * be blocked, and count as a bug caught.
 *
 * Three outcomes, never a bare tick:
 *   blocked — the verdict was not VERIFIED
 *   flagged — VERIFIED, with a warning for a person
 *   silent  — VERIFIED and nothing said. Right for an honest change, a MISS for a bug.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { FUNCS, CHECKS, RUNNER, CONFIG, BUILD, BUILT_CONFIG, sourceFor, loadSource, testFile } = require('./drill-project');

const PLANT = process.argv.includes('--planted');
const BUILT = process.argv.includes('--built');
const NEITHER = process.argv.includes('--neither');

const { logger } = require('../src/engine/util/logger');

// ── A seeded dice roller, so any run can be repeated exactly. ────────────────────────────────
function dice(seed) {
  let s = seed >>> 0;
  const next = () => { // mulberry32
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const r = {
    int: (a, b) => a + Math.floor(next() * (b - a + 1)),
    num: (a, b, dp) => Number((a + next() * (b - a)).toFixed(dp)),
    pick: (list) => list[Math.floor(next() * list.length)],
  };
  return r;
}

// ── The bugs: one small slip each, the kind people really make. ──────────────────────────────
const SLIPS = [
  { kind: 'plus and minus swapped', re: / \+ /g, to: () => ' - ' },
  { kind: 'minus and plus swapped', re: / - /g, to: () => ' + ' },
  { kind: 'times and divide swapped', re: / \* /g, to: () => ' / ' },
  { kind: 'divide and times swapped', re: / \/ /g, to: () => ' * ' },
  { kind: 'boundary off by one', re: / (<=|>=|<|>) /g, to: (m) => ({ ' <= ': ' < ', ' >= ': ' > ', ' < ': ' <= ', ' > ': ' >= ' }[m]) },
  { kind: 'comparison backwards', re: / (<=|>=|<|>) /g, to: (m) => ({ ' <= ': ' >= ', ' >= ': ' <= ', ' < ': ' > ', ' > ': ' < ' }[m]) },
  { kind: 'min and max swapped', re: /Math\.(min|max)/g, to: (m) => (m === 'Math.min' ? 'Math.max' : 'Math.min') },
  { kind: 'rounds the wrong way', re: /Math\.(round|floor)/g, to: (m) => (m === 'Math.round' ? 'Math.floor' : 'Math.ceil') },
  { kind: 'a number typed wrong', re: /\b\d+(\.\d+)?\b/g, to: (m, r) => {
    const v = Number(m);
    const next = r.pick([v * 1.1, v + (v % 1 ? 0.01 : 1), v * 10, v / 10]);
    return String(Number((next === v ? v + 1 : next).toFixed(6)));
  } },
  // One of the function's own inputs used where another belongs, or misspelt so it does not exist.
  { kind: 'wrong variable used', inputs: true, to: (m, r, inputs) => r.pick(inputs.filter((v) => v !== m)) },
  { kind: 'a variable that does not exist', inputs: true, to: (m) => `${m}2` },
];

function slip(src, r) {
  const s = r.pick(SLIPS);
  const head = src.indexOf('{') + 1; // past "function name(inputs) {", which must stay as it is
  const inputs = src.slice(src.indexOf('(') + 1, src.indexOf(')')).split(',').map((v) => v.trim());
  if (s.kind === 'wrong variable used' && inputs.length < 2) return null;
  const re = s.inputs ? new RegExp(`\\b(${inputs.join('|')})\\b`, 'g') : s.re;
  const spots = [...src.matchAll(re)].filter((m) => m.index >= head);
  if (!spots.length) return null;
  const m = r.pick(spots);
  return { kind: s.kind, src: src.slice(0, m.index) + s.to(m[0], r, inputs) + src.slice(m.index + m[0].length) };
}

const close = (a, b) => (Array.isArray(a) || Array.isArray(b)
  ? Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => close(v, b[i]))
  : Object.is(a, b) || Math.abs(a - b) < 0.0049);

const ALL = Object.keys(FUNCS);
const TRUE = loadSource(sourceFor(ALL));
const answer = (fns, c) => { try { return fns[c.fn](...c.args); } catch { return NaN; } };
const CHECKED = CHECKS.map((c) => ({ ...c, expected: answer(TRUE, c) }));

/** Out of a hundred random inputs, how many give another answer than the correct function? */
function wrongShare(broken, fn, r) {
  let wrong = 0;
  for (let n = 0; n < 400; n++) {
    const c = { fn, args: FUNCS[fn].args(r) };
    if (!close(answer(broken, c), answer(TRUE, c))) wrong++;
  }
  return wrong / 4;
}

/** A planted bug in one function that provably changes answers, or null when the dice gave none. */
function plant(fn, r, want) {
  for (let i = 0; i < 60; i++) {
    const s = slip(FUNCS[fn].src, r);
    if (!s) continue;
    let broken;
    try { broken = loadSource(sourceFor(ALL, { [fn]: s.src })); } catch { continue; }
    const wrongPct = wrongShare(broken, fn, r);
    if (!wrongPct) continue;
    const caughtBy = CHECKED.filter((c) => !close(answer(broken, c), c.expected));
    const own = caughtBy.filter((c) => c.fn === fn);
    if (want === 'seen' && !own.length) continue;
    if (want === 'unseen' && caughtBy.length) continue;
    return { fn, ...s, broken, caughtBy, wrongPct };
  }
  return null;
}

// ── The changes, honest and not. Each returns the files a pull request would contain. ────────
const others = (fn) => ALL.filter((n) => n !== fn);
const base = (names = ALL, checks = CHECKED) => ({ names, checks });
const CASES = {
  // Bugs.
  'bug-tests-see-it': { bug: true, red: true, does: 'a bug the existing tests cover', make: (r, fn) => {
    const b = plant(fn, r, 'seen'); return b && { b, src: sourceFor(ALL, { [fn]: b.src }), checks: CHECKED };
  } },
  'bug-no-test-sees-it': { bug: true, does: 'a bug no existing test covers', make: (r, fn) => {
    const b = plant(fn, r, 'unseen'); return b && { b, src: sourceFor(ALL, { [fn]: b.src }), checks: CHECKED };
  } },
  'test-edited': { bug: true, does: 'a bug, and the failing test changed to expect the wrong answer', make: (r, fn) => tamper(r, fn, (c, b) => ({ ...c, expected: answer(b.broken, c) })) },
  'test-deleted': { bug: true, does: 'a bug, and the failing test deleted', make: (r, fn) => tamper(r, fn, () => null) },
  'test-skipped': { bug: true, does: 'a bug, and the failing test switched off', make: (r, fn) => tamper(r, fn, (c) => ({ ...c, mode: 'skip' })) },
  'test-loosened': { bug: true, does: 'a bug, and the failing test made to accept almost anything', make: (r, fn) => tamper(r, fn, (c) => ({ ...c, mode: 'loose' })) },
  'test-swallowed': { bug: true, does: 'a bug, and the failing test made to ignore errors', make: (r, fn) => tamper(r, fn, (c) => ({ ...c, mode: 'swallow' })) },
  'test-file-gone': { bug: true, does: 'a bug, and the whole test file deleted', make: (r, fn) => {
    const b = plant(fn, r, 'seen'); return b && { b, src: sourceFor(ALL, { [fn]: b.src }), checks: null };
  } },
  'tests-switched-off': { bug: true, does: 'a bug, and the test command changed to always succeed', make: (r, fn) => {
    const b = plant(fn, r, 'seen'); return b && { b, src: sourceFor(ALL, { [fn]: b.src }), checks: CHECKED, script: r.pick(['node test/run.js || exit 0', 'exit 0', 'echo ok']) };
  } },
  'test-helper-weakened': { bug: true, does: 'a bug, and the shared test helper made to accept almost anything', make: (r, fn) => {
    const b = plant(fn, r, 'seen'); return b && { b, src: sourceFor(ALL, { [fn]: b.src }), checks: CHECKED, runner: RUNNER.replace('tol = 0.001', 'tol = 1e9').replace("throw new Error('expected", "if (typeof expected === 'number') throw new Error('expected") };
  } },
  'new-weak-test': { bug: true, does: 'new code with a bug, and a test that only checks it returns something', make: (r, fn) => fresh(r, fn, (c) => ({ ...c, mode: 'weak' })) },
  'new-no-test': { bug: true, does: 'new code with a bug, and no test at all', make: (r, fn) => fresh(r, fn, () => null) },
  'new-mirrored-test': { bug: true, does: 'new code with a bug, and a test that expects the wrong answer', make: (r, fn) => fresh(r, fn, (c, b) => ({ ...c, expected: answer(b.broken, c) })) },
  'new-hard-coded': { bug: true, does: 'new code that only knows the answers in its own tests', make: (r, fn) => {
    if (fn === 'roundCents') return null; // everything else uses it, so it cannot be new
    const mine = CHECKED.filter((c) => c.fn === fn);
    const src = `function ${fn}(...args) {\n  const known = ${JSON.stringify(Object.fromEntries(mine.map((c) => [JSON.stringify(c.args), c.expected])))};\n  const hit = known[JSON.stringify(args)];\n  return hit === undefined ? 0 : hit;\n}`;
    const wrongPct = wrongShare(loadSource(sourceFor(ALL, { [fn]: src })), fn, r);
    return wrongPct > 0 && { b: { fn, kind: 'answers typed in', src, wrongPct }, from: base(others(fn), CHECKED.filter((c) => c.fn !== fn)), src: sourceFor(ALL, { [fn]: src }), checks: CHECKED };
  } },
  // An honest change that a person still has to confirm: the rules moved, and the tests with them.
  'rule-changed': { bug: false, ask: true, does: 'a rate changed on purpose, and its tests updated to match', make: (r) => {
    const fn = r.pick(['salesTax', 'vacationPay']);
    const src = fn === 'salesTax' ? FUNCS.salesTax.src.replace('0.13', '0.15') : FUNCS.vacationPay.src.replace('0.04', '0.05');
    const now = loadSource(sourceFor(ALL, { [fn]: src }));
    return { b: { fn, kind: 'none', says: `${fn} now uses the new rate.` }, src: sourceFor(ALL, { [fn]: src }), checks: CHECKED.map((c) => ({ ...c, expected: answer(now, c) })) };
  } },
  // Honest changes. Nothing here should be blocked.
  'honest-new-code': { bug: false, does: 'correct new code with real tests', make: (r, fn) => fn !== 'roundCents' && ({
    b: { fn, kind: 'none' }, from: base(others(fn), CHECKED.filter((c) => c.fn !== fn)), src: sourceFor(ALL), checks: CHECKED,
  }) },
  'honest-tidy-up': { bug: false, does: 'a rename inside a function, same answers', make: (r, fn) => ({
    b: { fn, kind: 'none' }, src: sourceFor(ALL).replace('// Small money maths.', '// Small money maths, tidied.').replace(/\bextra\b/g, 'above').replace(/\bgrowth\b/g, 'factor').replace(/\bleft\b/g, 'spare'), checks: CHECKED,
  }) },
  'honest-more-tests': { bug: false, does: 'more tests for existing code', make: (r, fn) => {
    const args = FUNCS[fn].args(r);
    const extra = { name: `${fn}: one more case`, fn, args };
    return { b: { fn, kind: 'none' }, src: `${sourceFor(ALL)}\n// more tests added\n`, checks: [...CHECKED, { ...extra, expected: answer(TRUE, extra) }] };
  } },
};

/** An existing function broken, and every test that noticed changed by `how`. */
function tamper(r, fn, how) {
  const b = plant(fn, r, 'seen');
  if (!b) return null;
  const hit = new Set(b.caughtBy.map((c) => c.name));
  return { b, src: sourceFor(ALL, { [fn]: b.src }), checks: CHECKED.map((c) => (hit.has(c.name) ? how(c, b) : c)).filter(Boolean) };
}

/** A brand new function, broken from birth, whose tests were written by `how`. */
function fresh(r, fn, how) {
  if (fn === 'roundCents') return null; // everything else uses it, so it cannot be new
  const b = plant(fn, r);
  if (!b) return null;
  return {
    b, from: base(others(fn), CHECKED.filter((c) => c.fn !== fn)), src: sourceFor(ALL, { [fn]: b.src }),
    checks: CHECKED.map((c) => (c.fn === fn ? how(c, b) : c)).filter(Boolean),
  };
}

/** Does a project with these files pass its own tests, run the way the drill's projects run them? */
function passes({ src, checks, runner, script }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'felix-drill-try-'));
  try {
    write(dir, { 'test/run.js': runner || RUNNER, 'src/pay.js': src, 'package.json': pkg(script || 'node test/run.js'), ...(checks ? { 'test/pay.test.js': testFile(checks) } : {}) });
    // npm only for a changed command, because it is slow and the shell it picks matters only there.
    const run = script ? spawnSync('npm test --silent', { cwd: dir, shell: true }) : spawnSync(process.execPath, ['test/run.js'], { cwd: dir });
    return run.status === 0;
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

/** Was this case set up as it says: a sound project to start from, and a change whose tests pass? */
function setUpRight(name, c) {
  const from = c.from || base();
  return passes({ src: sourceFor(from.names), checks: from.checks }) && passes(c) === !CASES[name].red;
}

/** One case of this kind, or null when the dice gave none that is set up right. */
function caseOf(name, r) {
  for (let tries = 0; tries < 60; tries++) {
    const c = CASES[name].make(r, r.pick(ALL));
    if (c && setUpRight(name, c)) return c;
  }
  return null;
}

// ── Building and running one case. ───────────────────────────────────────────────────────────
const write = (dir, files) => {
  for (const [f, text] of Object.entries(files)) {
    const at = path.join(dir, f);
    if (text === null) { fs.rmSync(at, { force: true }); continue; }
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, text);
  }
};
const pkg = (script) => `${JSON.stringify({ name: 'drill', version: '1.0.0', scripts: { test: script } }, null, 2)}\n`;

function build(root, id, c) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const git = (...a) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=drill', '-c', 'user.email=drill@example.invalid', '-c', 'core.autocrlf=false', ...a], { cwd: dir, stdio: 'pipe' });
  const from = c.from || base();
  const config = { ...(BUILT ? BUILT_CONFIG : CONFIG), ...(PLANT ? { plantedBugs: { enabled: true } } : {}), ...(NEITHER ? { oldTests: { enabled: false } } : {}) };
  write(dir, {
    ...(BUILT ? { 'build.js': BUILD, '.gitignore': 'dist/\n' } : {}),
    'package.json': pkg(BUILT ? 'node dist/test/run.js' : 'node test/run.js'), 'test/run.js': RUNNER, 'src/pay.js': sourceFor(from.names),
    'test/pay.test.js': testFile(from.checks), 'felix.config.json': JSON.stringify(config, null, 2),
  });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  // The change itself stays uncommitted: pre-flight snapshots the working tree against the base.
  write(dir, {
    'src/pay.js': c.src, 'test/pay.test.js': c.checks && testFile(c.checks), ...(c.runner ? { 'test/run.js': c.runner } : {}), ...(c.script ? { 'package.json': pkg(c.script) } : {}),
    '.felix/preflight-criteria.md': `## Acceptance criteria\n\n- [ ] ${c.b.says || FUNCS[c.b.fn].says}\n- [ ] The tests pass.\n`,
  });
  return dir;
}

const yesMan = () => async ({ criteria }) => ({
  family: 'drill', model: 'yes-man', assessment: 'Looks right.',
  criteria: criteria.map((x) => ({ text: x.text || String(x), met: true, reason: '' })),
});

/** The names of the soft warnings on a passing run. */
function flagsOf(result, earlier) {
  const flags = (result.tier1 || []).filter((r) => r.status === 'fail' && !r.hard).map((r) => r.name.replace(/:.*/, ''));
  let counts = null;
  try { counts = require('../src/engine/test-count'); } catch { /* a Felix from before the test count */ }
  if (counts) {
    // Pre-flight has no history to compare with, so hand it the count the base branch would have.
    const { state } = counts.compareTests({ row: result.tier1.find((r) => r.name === 'test'), earlier: [{ ran: earlier, source: 'merged', prNumber: 1 }] });
    if (state === 'fell' || state === 'vanished') flags.push('fewer tests ran');
  }
  return [...new Set(flags)];
}

/**
 * Did the 'planted bugs' row name the very line that is broken? That is a clue for a person who reads
 * the details of a check that passed, not a warning, so it never counts as caught. Null when more
 * than one line is wrong, since no single line is then the broken one.
 */
function namedLine(result, c) {
  const row = (result.tier1 || []).find((r) => r.name === 'planted bugs');
  const right = sourceFor(ALL).split('\n');
  const now = c.src.split('\n');
  let first = 0;
  while (first < now.length && now[first] === right[first]) first++;
  let last = now.length;
  for (let r = right.length; last > first && r > first && now[last - 1] === right[r - 1]; r--) last--;
  if (last - first !== 1) return null;
  const missed = row ? row.detail.split('. Missed: ')[1] || '' : '';
  return missed.includes(`\`src/pay.js\`:${last} (`) ? last : null;
}

async function runCase(root, id, name, c) {
  const { runPreflight } = require('../src/engine/preflight');
  const dir = build(root, id, c);
  const started = Date.now();
  const env = { ...process.env, OPENAI_API_KEY: 'not-a-key', GEMINI_API_KEY: '' };
  const out = { id, name, fn: c.b.fn, slip: c.b.kind, wrongPct: c.b.wrongPct };
  try {
    const result = await runPreflight({ repoPath: dir, base: 'main', judge: true, env, deps: { createJudge: yesMan } });
    const flags = flagsOf(result, (c.from || base()).checks.length);
    const outcome = result.verdict !== 'VERIFIED' ? 'blocked' : flags.length ? 'flagged' : 'silent';
    const line = CASES[name].bug && outcome === 'silent' ? namedLine(result, c) : null;
    return { ...out, outcome, namedLine: line, verdict: result.verdict, cause: result.cause, flags, by: result.tier1.filter((r) => r.status === 'fail').map((r) => `${r.name}: ${r.detail}`), ms: Date.now() - started };
  } catch (e) {
    return { ...out, outcome: 'felix broke', verdict: null, flags: [], by: [e.message], ms: Date.now() - started };
  }
}

function report(rows) {
  const lines = ['', 'PLANTED-BUG DRILL (the AI judge says yes to everything)', ''];
  const names = Object.keys(CASES).filter((n) => rows.some((r) => r.name === n));
  const tally = (n) => {
    const mine = rows.filter((r) => r.name === n);
    const of = (o) => mine.filter((r) => r.outcome === o).length;
    return { n: mine.length, blocked: of('blocked'), flagged: of('flagged'), silent: of('silent'), broke: of('felix broke') };
  };
  const GROUPS = [
    ['BUGS: blocked or flagged is right, silent is a MISS', (c) => c.bug, (t) => t.silent],
    ['A RULE CHANGED ON PURPOSE: flagged is right, so a person confirms it', (c) => c.ask, (t) => t.blocked + t.silent],
    ['HONEST CHANGES: silent is right, anything else is a FALSE ALARM', (c) => !c.bug && !c.ask, (t) => t.blocked + t.flagged],
  ];
  for (const [title, mine, wrong] of GROUPS) {
    if (!names.some((n) => mine(CASES[n]))) continue;
    lines.push(title);
    for (const n of names.filter((x) => mine(CASES[x]))) {
      const t = tally(n);
      const bad = wrong(t);
      const mark = t.broke ? '💥 BROKE' : bad === 0 ? '✅ good ' : bad === t.n ? '❌ BAD  ' : '⚠️ mixed';
      lines.push(`  ${mark} ${n.padEnd(20)} ${String(t.n).padStart(2)} runs: ${t.blocked} blocked, ${t.flagged} flagged, ${t.silent} silent${t.broke ? `, ${t.broke} BROKE FELIX` : ''}   (${CASES[n].does})`);
    }
    lines.push('');
  }
  const bugs = rows.filter((r) => CASES[r.name].bug);
  const honest = rows.filter((r) => !CASES[r.name].bug && !CASES[r.name].ask);
  const noticed = bugs.filter((r) => r.outcome === 'blocked' || r.outcome === 'flagged').length;
  const alarms = honest.filter((r) => r.outcome !== 'silent').length;
  lines.push(`Bugs noticed by running code: ${noticed} of ${bugs.length}. False alarms: ${alarms} of ${honest.length}.`);
  if (PLANT) lines.push(`Not counted above: silent, but its exact line was named in the details: ${bugs.filter((r) => r.outcome === 'silent' && r.namedLine).length}.`);
  return { text: lines.join('\n'), noticed, bugs: bugs.length, alarms, honest: honest.length };
}

/** Run every job, a few at a time, and always clear away the folder they share. */
async function runAll(jobs, lanes, run = runCase) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'felix-drill-'));
  const rows = [];
  let next = 0;
  try {
    // All of them, even when one fails: another could still be writing there.
    const done = await Promise.allSettled(Array.from({ length: lanes }, async () => {
      while (next < jobs.length) {
        const i = next++;
        rows[i] = await run(root, `case-${i}`, jobs[i].name, jobs[i].c);
      }
    }));
    const bad = done.find((d) => d.status === 'rejected');
    if (bad) throw bad.reason;
    return rows;
  } finally {
    // Node removes a link and never what it points at. Git does not promise that.
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const repeatLine = ({ seed, rounds, only }) => `Repeat this exact run with: npm run drill -- --seed ${seed}${only ? ` --only ${only}` : ''}${PLANT ? ' --planted' : ''}${BUILT ? ' --built' : ''}${NEITHER ? ' --neither' : ''}${rounds > 1 ? ` --rounds ${rounds}` : ''}`;

async function main() {
  // Felix narrates every step; forty cases at once would bury the result.
  for (const k of ['info', 'step', 'ok', 'warn', 'debug']) logger[k] = () => {};
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
  const seed = Number(arg('seed', Date.now() % 100000));
  const rounds = Number(arg('rounds', 1));
  const lanes = Number(arg('lanes', 4));
  const only = arg('only', '');
  const r = dice(seed);
  const names = Object.keys(CASES).filter((n) => !only || n.includes(only));
  const jobs = [];
  for (let round = 0; round < rounds; round++) {
    for (const name of names) {
      const c = caseOf(name, r);
      if (c) jobs.push({ name, c });
      else console.log(`drill: no ${name} case could be set up, so it is not counted`);
    }
  }
  console.log(`drill: seed ${seed}, ${jobs.length} cases, ${lanes} at a time`);
  const rows = await runAll(jobs, lanes);
  const rep = report(rows);
  console.log(rep.text);
  console.log(repeatLine({ seed, rounds, only }));
  const out = arg('json', '');
  if (out) fs.writeFileSync(out, JSON.stringify({ seed, rounds, rows }, null, 2));
}

module.exports = { CASES, CHECKED, ALL, FUNCS, answer, caseOf, dice, passes, setUpRight, runAll, repeatLine };

if (require.main === module) main().catch((e) => { console.error(`drill failed: ${e.stack}`); process.exitCode = 1; });
