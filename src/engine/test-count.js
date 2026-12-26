/**
 * test-count.js — how many tests ran, and whether that is fewer than before.
 *
 * WHY. A passing test run says nothing about how much of the suite is still there. Deleted or
 * switched-off tests keep it green, so Felix reads the total the runner prints and compares it
 * with earlier runs. Information only: nothing here reaches the verdict, the gate or the judge.
 *
 * The text read here is printed by the code under review. It catches accidents, not a determined
 * cheat. So the regexes are anchored to a whole line and have no overlapping repeats, and only
 * whole numbers ever leave this module.
 *
 * Pure: no I/O.
 */

const MAX_COUNT = 9999999;
const MAX_SUMMARY_LINES = 50;

const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]/g;

const RUNNERS = [
  // "Tests  3 failed | 1240 passed | 5 skipped (1248)". The "Test Files" line does not match.
  ['vitest', /^Tests\s+(?:no tests|\d+ (?:failed|passed|skipped|todo|expected fail)(?: \| \d+ (?:failed|passed|skipped|todo|expected fail))* \(\d+\))$/],
  // "Tests:       1 failed, 2 skipped, 100 passed, 103 total"
  ['jest', /^Tests:\s+(?:\d+ (?:failed|skipped|todo|passed), )*\d+ total$/],
  // "=== 120 passed, 3 skipped in 4.32s ===", with or without the = signs.
  ['pytest', /^(?:=+ )?(?:no tests ran|\d+ (?:passed|failed|skipped|deselected|xfailed|xpassed|warnings?|errors?|rerun)(?:, \d+ (?:passed|failed|skipped|deselected|xfailed|xpassed|warnings?|errors?|rerun))*) in \d+(?:\.\d+)?s(?: \([\d:]+\))?(?: =+)?$/],
];

// jest's "total" includes the skipped ones, so it is deliberately in neither list.
const RAN = new Set(['passed', 'failed', 'xfailed', 'xpassed', 'expected fail']);
const SKIPPED = new Set(['skipped', 'todo']);

const clean = (line) => String(line).replace(ANSI_RE, '').trim();
const runnerOf = (text) => RUNNERS.find(([, re]) => re.test(text));

function isSummaryLine(line) {
  return Boolean(runnerOf(clean(line)));
}

/** { ran, skipped, runner } summed over every summary line, or null when there is no count. */
function parseTestCount(lines) {
  let ran = 0;
  let skipped = 0;
  let found = 0;
  const runners = new Set();
  for (const line of lines || []) {
    const text = clean(line);
    const hit = runnerOf(text);
    if (!hit) continue;
    if (++found > MAX_SUMMARY_LINES) return null;
    runners.add(hit[0]);
    for (const [, digits, word] of text.matchAll(/(\d+) (expected fail|[a-z]+)/g)) {
      const n = Number(digits);
      if (n > MAX_COUNT) return null;
      if (RAN.has(word)) ran += n;
      else if (SKIPPED.has(word)) skipped += n;
    }
  }
  if (!found || ran > MAX_COUNT || skipped > MAX_COUNT) return null;
  return { ran, skipped, runner: runners.size > 1 ? 'mixed' : [...runners][0] };
}

const isCount = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_COUNT;

/**
 * Compare this run's test row with `earlier`: [{ ran, source: 'merged'|'this_pr', prNumber }].
 * A run that did not pass is already reported, so it is never compared.
 */
function compareTests({ row, earlier = [] } = {}) {
  if (!row || row.status !== 'pass') return { state: 'not_run', ran: null, skipped: null, baseline: null };

  // The highest count wins, and on a tie the merged one.
  let baseline = null;
  for (const e of earlier) {
    if (!e || !isCount(e.ran)) continue;
    if (!baseline || e.ran > baseline.ran || (e.ran === baseline.ran && e.source === 'merged')) baseline = e;
  }

  const t = row.tests;
  if (!t || !isCount(t.ran)) {
    return { state: baseline && baseline.ran > 0 ? 'vanished' : 'not_counted', ran: null, skipped: null, baseline };
  }
  const state = !baseline ? 'first' : t.ran < baseline.ran ? 'fell' : 'ok';
  return { state, ran: t.ran, skipped: isCount(t.skipped) ? t.skipped : 0, baseline };
}

const num = (n) => n.toLocaleString('en-US');

/** "the last merged pull request (120)". Never "#120": GitHub would cross-reference it. */
function where(baseline) {
  const what = baseline.source === 'merged' ? 'the last merged pull request' : 'an earlier run of this pull request';
  const which = baseline.source === 'merged' && Number.isInteger(baseline.prNumber) ? ` (${baseline.prNumber})` : '';
  return `${what}${which}`;
}

/** Fixed words plus whole numbers only. */
function testLines(comparison) {
  const { state, ran, skipped, baseline } = comparison || {};
  const hasBase = Boolean(baseline) && isCount(baseline.ran);
  const counted = isCount(ran) && isCount(skipped);
  const now = () => `**Tests run:** ${num(ran)} ran, ${num(skipped)} skipped.`;

  if (state === 'ok' && counted && hasBase) return [`${now()} No fewer than the ${num(baseline.ran)} in ${where(baseline)}.`];
  if (state === 'first' && counted) return [`${now()} No earlier count to compare with.`];
  if (state === 'not_counted') return ['**Tests run:** not counted. The test command prints no total Felix can read.'];
  if (state === 'fell' && counted && hasBase) {
    return [`⚠️ **Fewer tests ran:** ${num(ran)} now, ${num(baseline.ran)} in ${where(baseline)}. `
      + `That is ${num(baseline.ran - ran)} fewer. Someone should confirm they were meant to go.`];
  }
  if (state === 'vanished' && hasBase) {
    return [`⚠️ **Fewer tests ran:** none counted now, ${num(baseline.ran)} in ${where(baseline)}. `
      + 'Someone should confirm the tests still run.'];
  }
  return [];
}

module.exports = { isSummaryLine, parseTestCount, compareTests, testLines };
