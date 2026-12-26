/**
 * summary.js — the plain-English report card at the top of the PR comment.
 *
 * A reader who does not read code should be able to answer three questions from the first few
 * lines: what did Felix actually RUN and see work, what is only an AI's opinion, and what was
 * NOT checked. Those are different strengths of evidence, and the old comment mixed them in one
 * table, so a judged criterion looked as solid as a passing test.
 *
 * THE PR AUTHOR NEVER WRITES A WORD OF THIS. Everything here comes from a fixed vocabulary plus
 * counts, criterion numbers, and the route paths / flow names of rows that carry a `kind`. Those
 * come from the BASE branch's config, not from the PR. Nothing is ever taken from check detail or
 * output, criterion text, the judge's words, the spec source, the PR title or file names, because
 * all of those are PR-controlled and this block is the part people actually read and trust.
 * Route paths and flow names are still scrubbed and put in a code span, as a second fence.
 *
 * Pure: no I/O, so the hostile-PR test can hammer it directly.
 */

const { notRunChecks } = require('./verdict');

const MAX_LIST = 10;        // names shown per line before "and N more"
const MAX_NAME_CHARS = 60;

/** Text from outside Felix, made safe to print inside a code span on one line. */
function code(raw, max = MAX_NAME_CHARS) {
  const cleaned = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '') // invisible, or reverses the text
    .replace(/[`|<>[\]@]/g, '')
    // Ticks, crosses and other pictures are how Felix says how something went. Only Felix gets to.
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u2600-\u27bf\u20e3\u{1f3fb}-\u{1f3ff}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .toWellFormed(); // the cut can land in the middle of an emoji
  return `\`${cleaned || '(unnamed)'}\``;
}

const plural = (n, one, many) => (n === 1 ? one : many);

/** "1" / "1 and 2" / "1, 2 and 4". */
function joinAnd(list) {
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

function nameList(names) {
  const shown = names.slice(0, MAX_LIST).join(', ');
  return names.length > MAX_LIST ? `${shown} and ${names.length - MAX_LIST} more` : shown;
}

// Checks Felix names itself. A Map, not an object: a row called "constructor" must not match.
const NAMED = new Map([
  ['install', { subject: 'the dependency install', pass: 'the dependencies installed', fail: 'the dependencies did not install', none: 'no install step is configured' }],
  ['preTest', { subject: 'the test setup step', pass: 'the test setup step passed', fail: 'the test setup step failed' }],
  ['build/smoke', { subject: 'the build', pass: 'the build succeeded', fail: 'the build failed', none: 'no build step is configured' }],
  ['test', { subject: "the project's own tests", pass: "the project's own tests passed", fail: "the project's own tests failed", none: 'no test command is configured' }],
  ['secrets scan', { subject: 'the secrets scan', pass: 'the secrets scan found nothing', fail: 'the secrets scan found possible secrets' }],
  ['secrets scan (external)', { subject: 'the external secrets scan', pass: 'the external secrets scan found nothing', fail: 'the external secrets scan found possible secrets' }],
  ['lint', { subject: 'the lint check', pass: 'the lint check passed', fail: 'the lint check reported problems' }],
  ['typecheck', { subject: 'the type check', pass: 'the type check passed', fail: 'the type check reported problems' }],
  ['crap', { subject: 'the complexity check', pass: 'the complexity check passed', fail: 'the complexity check flagged functions' }],
  ['old tests', { subject: 'the old versions of the tests this change edited', pass: (c) => (c.commandOnly ? 'the old test commands still succeed with the new code' : 'the test command still succeeds with the old versions of the test files this change edited put back'), fail: (c) => `the old versions of the tests this change edited fail with the new code, so confirm the behaviour was meant to change${c.failures && c.failures.list && c.failures.list.length ? '; the answers that changed are listed under old tests' : ''}`, skip: 'running the old versions of the tests this change edited gave no answer' }],
  ['planted bugs', { subject: 'the planted-bugs check', pass: (c) => `the tests noticed most of the bugs Felix planted in the changed lines${c.missed ? ', but not all: the checks list names each spot they missed' : ''}`, fail: (c) => (c.neverRun ? 'the tests noticed none of the bugs Felix planted, because they do not run the changed code or run a prebuilt copy of it' : 'the tests missed most of the bugs Felix planted in the changed lines, so they could miss a real one') }],
  ['deps', { subject: 'the dependency-direction check', pass: 'the dependency-direction check passed', fail: 'the dependency-direction check flagged new problems' }],
]);

// Rows that carry a `kind` come from the configured drive step. `prefix` is how Felix names them.
const KINDS = {
  route: {
    prefix: 'drive ',
    pass: (n, l) => `${n} ${plural(n, 'route', 'routes')} answered correctly (${l})`,
    fail: (n, l) => `${n} ${plural(n, 'route', 'routes')} did not answer correctly (${l})`,
    skip: (c, why) => `route ${c} was not checked (${why})`,
  },
  page: {
    prefix: 'page ',
    pass: (n, l) => `${n} ${plural(n, 'page', 'pages')} opened in a real browser (${l})`,
    fail: (n, l) => `${n} ${plural(n, 'page', 'pages')} did not load properly in a real browser (${l})`,
    skip: (c, why) => `page ${c} was not opened in a browser (${why})`,
  },
  flow: {
    prefix: 'flow: ',
    pass: (n, l) => `${n} ${plural(n, 'click-through', 'click-throughs')} passed (${l})`,
    fail: (n, l) => `${n} ${plural(n, 'click-through', 'click-throughs')} failed (${l})`,
    skip: (c, why) => `click-through ${c} did not run (${why})`,
  },
};

// The only skip reasons we echo, matched against the WHOLE detail string. Anything else, such as
// a launch error that quotes the machine, points the reader at the checks list.
const FIXED_SKIP_REASONS = new Map([
  ['did not run: drive.startCommand is not set', 'no start command is set'],
  ['did not run: the app did not start', 'the app did not start'],
  ['did not run: install failed', 'install failed'],
]);

// Launch problems carry variable text (Playwright's own error), so only the fixed prefix that
// launchBrowser writes is matched, and only our own words are printed.
const SKIP_REASON_PREFIXES = [
  ['did not run: Playwright not installed', 'no browser is installed'],
  ['did not run: browser launch failed', 'the browser did not start'],
];

function skipReason(detail) {
  const d = String(detail || '');
  if (FIXED_SKIP_REASONS.has(d)) return FIXED_SKIP_REASONS.get(d);
  const hit = SKIP_REASON_PREFIXES.find(([p]) => d.startsWith(p));
  return hit ? hit[1] : 'the reason is in the checks list below';
}

const SOFT_NOTE = ' (advisory, does not change the verdict)';

function identify(c) {
  const name = typeof c.name === 'string' ? c.name : '';
  const k = typeof c.kind === 'string' && Object.prototype.hasOwnProperty.call(KINDS, c.kind) ? KINDS[c.kind] : null;
  if (k && name.startsWith(k.prefix)) return { type: 'kind', kind: c.kind, label: name.slice(k.prefix.length) };
  if (c.kind === 'boot' && name === 'drive boot') return { type: 'boot' };
  if (NAMED.has(name)) return { type: 'named', info: NAMED.get(name) };
  if (name.startsWith('testOne: ')) return { type: 'testOne' };
  return { type: 'other' };
}

/** Sort every Tier 1 row into proven / problems / not checked, as lines of fixed text. */
function tier1Lines(tier1) {
  const lists = { pass: [], fail: [], skip: [] };
  const byGroup = new Map();

  // Counted groups are created on first sight, so the line sits where its first row was.
  const group = (st, soft, id, make) => {
    const key = `${st}|${soft ? 1 : 0}|${id}`;
    let g = byGroup.get(key);
    if (!g) { g = { n: 0, names: [], soft, make }; byGroup.set(key, g); lists[st].push(g); }
    return g;
  };

  for (const c of Array.isArray(tier1) ? tier1 : []) {
    if (!c || typeof c !== 'object') continue;
    const st = c.status === 'pass' ? 'pass' : c.status === 'fail' ? 'fail' : 'skip';
    const soft = st === 'fail' && c.hard === false;
    const id = identify(c);

    if (id.type === 'kind') {
      const k = KINDS[id.kind];
      if (st === 'skip') {
        lists.skip.push({ text: k.skip(code(id.label), skipReason(c.detail)) });
      } else {
        const g = group(st, soft, id.kind, (gr) => k[st](gr.n, nameList(gr.names)));
        g.n++; g.names.push(code(id.label));
      }
    } else if (id.type === 'boot') {
      lists[st].push({ text: st === 'skip' ? 'starting the app did not run' : 'the app did not start', soft });
    } else if (id.type === 'named') {
      const i = id.info;
      let text;
      if (st !== 'skip') text = typeof i[st] === 'function' ? i[st](c) : i[st];
      else if (c.detail === 'no command configured') text = i.none || `${i.subject} is not configured`;
      else text = i.skip || `${i.subject} did not run${c.detail === 'install failed' ? ' (install failed)' : ''}`;
      lists[st].push({ text, soft });
    } else if (id.type === 'testOne') {
      const g = group(st, soft, 'testOne', (gr) => {
        const files = `${gr.n} changed test ${plural(gr.n, 'file', 'files')}`;
        return st === 'pass' ? `${files} re-run and passed`
          : st === 'fail' ? `${files} failed when re-run`
          : `${files} not re-run`;
      });
      g.n++;
    } else {
      const g = group(st, soft, 'other', (gr) => {
        const what = `${gr.n} other ${plural(gr.n, 'check', 'checks')}`;
        return st === 'pass' ? `${what} passed` : st === 'fail' ? `${what} failed` : `${what} did not run`;
      });
      g.n++;
    }
  }

  const finish = (list) => list.map((e) => (e.make ? e.make(e) : e.text) + (e.soft ? SOFT_NOTE : ''));
  return { proven: finish(lists.pass), problems: finish(lists.fail), skipped: finish(lists.skip) };
}

/** The AI-opinion line. Every criterion the judge returned is named, by 1-based position. */
function opinionLine(tier3) {
  const crits = tier3 && Array.isArray(tier3.criteria) ? tier3.criteria : [];
  if (!crits.length) return null;
  const met = [];
  const unmet = [];
  crits.forEach((c, i) => { (c && c.met === true ? met : unmet).push(i + 1); });
  const word = (a) => plural(a.length, 'criterion', 'criteria');
  const be = (a) => plural(a.length, 'is', 'are');
  const parts = [];
  if (met.length) parts.push(`${word(met)} ${joinAnd(met)} ${be(met)} met`);
  if (unmet.length) parts.push(`${word(unmet)} ${joinAnd(unmet)} ${be(unmet)} NOT met`);
  return `an AI read the code and believes ${parts.join(', and that ')}. Nothing was run to prove any single criterion.`;
}

// Why the judge did not run, by cause. Fixed text only.
const JUDGE_ABSENT = {
  __proto__: null,
  fork: 'the AI judge does not run on pull requests from forks',
  judge_unconfigured: 'no AI judge key is set up',
  judge_error: 'the AI judge hit an error',
  judge_unavailable_unknown: 'the AI judge gave no result',
  spec_changed: 'the criteria changed after they were first graded',
  attempts_exhausted: 'this pull request used all of its AI judge attempts',
  spec_too_large: 'the criteria are too large to grade',
  install_failed: 'the install failed, so nothing could be graded',
  base_conflict: 'it conflicts with the base branch, so nothing could be graded',
  base_unavailable: 'the base branch could not be merged in, so nothing could be graded',
};

function hasRealSpec(spec) {
  if (!spec) return false;
  if (spec.hadRealSpec !== undefined) return Boolean(spec.hadRealSpec);
  return Number(spec.total) > 0;   // older callers did not pass hadRealSpec
}

const SKIPPED_NOTE = {
  __proto__: null,
  draft: 'everything. This pull request is a draft.',
  non_behavioral: 'everything. Only files that do not affect behavior changed.',
};

/** How many configured checks never ran, as words. '' when none. */
function notRunHeadline(tier1) {
  const n = notRunChecks(tier1).length;
  return n ? `${n} configured ${plural(n, 'check', 'checks')} did not run` : '';
}

/** Check-run title: the verdict, plus the not-run count when there is one. */
function checkTitle(verdict, tier1) {
  const h = notRunHeadline(tier1);
  return `Felix: ${verdict}${h ? ` (${h})` : ''}`;
}

/**
 * @returns {string[]} markdown lines (no trailing blank line)
 */
function buildSummary({ verdict, cause, spec, tier1, tier3 } = {}) {
  const L = ['**In plain English**', ''];

  // Pre-flight runs the checks even on a docs-only change, so "ran none" holds only with no rows.
  const rows = Array.isArray(tier1) ? tier1 : [];
  if (verdict === 'SKIPPED' && !rows.length) {
    L.push('- ✅ **Proven by running:** nothing. Felix ran none of this code.');
    L.push("- 🧠 **Only an AI's opinion:** nothing.");
    L.push(`- ⚠️ **Not checked:** ${SKIPPED_NOTE[cause] || 'everything. Felix skipped this pull request.'}`);
    return L;
  }

  const t = tier1Lines(tier1);
  const opinion = opinionLine(tier3);

  const notChecked = [...t.skipped];
  if (!opinion) {
    if (hasRealSpec(spec)) {
      const n = Number(spec.total);
      const what = n > 0 ? `the ${n} acceptance ${plural(n, 'criterion', 'criteria')}` : 'the acceptance criteria';
      notChecked.push(`${what} (${JUDGE_ABSENT[cause] || 'there is no AI judge result'})`);
    } else {
      notChecked.push('whether the change does what it should: no acceptance criteria were written');
    }
  }
  // Silent when the base could not be merged: nothing ran, which says nothing about the config.
  if (!String(cause).startsWith('base_') && !rows.some((c) => c && (c.kind === 'page' || c.kind === 'flow'))) {
    notChecked.push('no page was opened in a browser (browser checks are not turned on for this project)');
  }

  // "Ran none of this code" is only true when there are no rows at all. A run whose checks all
  // failed did run the code, and the Problems line says what happened.
  const nothing = rows.length ? 'nothing.' : 'nothing. Felix ran none of this code.';
  L.push(`- ✅ **Proven by running:** ${t.proven.length ? `${t.proven.join('; ')}.` : nothing}`);
  L.push(`- 🧠 **Only an AI's opinion:** ${opinion || (tier3 ? 'nothing.' : 'nothing. There is no AI judge result.')}`);
  if (t.problems.length) L.push(`- ❌ **Problems found:** ${t.problems.join('; ')}.`);
  L.push(`- ⚠️ **Not checked:** ${notChecked.length ? `${notChecked.join('; ')}.` : 'nothing.'}`);
  return L;
}

module.exports = { buildSummary, notRunHeadline, checkTitle, code };
