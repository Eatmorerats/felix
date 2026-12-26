/**
 * failed-tests.js — which tests failed, and what each one got instead of what it wanted.
 *
 * "exit 1 in 3000ms" tells the owner nothing. "net pay of $5,000: now 3700, the test expects 3800"
 * is a question they can answer without reading code. The names and values come from the test
 * runner's own output, so they are the pull request's words: only ever shown inside a code span,
 * and never used to decide anything.
 *
 * Output it does not recognise gives an empty list, and the row reads as it always did.
 */

const { code } = require('./summary');

const MAX_CHARS = 400;   // read of any one line. It also bounds the patterns below.
const MAX_LISTED = 20;   // kept on the row
const MAX_SHOWN = 5;     // in the comment
const NAME_CHARS = 160;
const WHY_CHARS = 140;

const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const clean = (line) => String(line).slice(0, MAX_CHARS * 2).replace(ANSI_RE, '')
  .replace(/[\r\u2028\u2029]/g, ' ').trim().slice(0, MAX_CHARS);

// A value short and plain enough to put in a sentence.
const VALUE = "(?:-?\\d(?:[\\d.,e+-]*\\d)?|'[^']{0,80}'|\"[^\"]{0,80}\"|true|false|null|undefined|NaN)";
const re = (source) => new RegExp(source);

// ── A line that names a failing test ─────────────────────────────────────────────────────────
const NAMES = [
  // vitest: " FAIL  src/pay.test.ts > net pay > never goes below zero"
  { re: /^FAIL\s+\S.*? > (.+)$/, shares: true, make: (m) => ({ name: m[1].replace(/ > /g, ' › ') }) },
  // vitest, a file that would not load: " FAIL  src/pay.test.ts [ src/pay.test.ts ]"
  { re: /^FAIL\s+(\S+) \[ .+ \]$/, shares: true, make: (m) => ({ name: `${m[1]} (the whole file)` }) },
  // jest: "  ● net pay › never goes below zero"
  { re: /^● (?!Console$|Validation |Deprecation )(.+)$/, make: (m) => ({ name: m[1] }) },
  // pytest: "FAILED tests/test_pay.py::TestPay::test_net - assert 3700 == 3800"
  { re: /^FAILED \S+?\.py::(.+?)(?: - (.+))?$/, make: (m) => ({ name: m[1].replace(/::/g, ' › '), ...reason(m[2] || '') }) },
  // node:test: "✖ never goes below zero (2.2ms)". A group with a failure in it looks the same.
  { re: /^✖ (.+) \(\d[\d.]*ms\)$/, maybeGroup: true, make: (m) => ({ name: m[1] }) },
  // plain scripts, Felix's own among them: "  ✗ never goes below zero"
  { re: /^✗ (.+)$/, make: (m) => ({ name: m[1] }) },
];

// ── A line that says why ─────────────────────────────────────────────────────────────────────
const ERROR = /^(?:\w*Error|AssertionError)(?: \[\w+\])?: (.+)$/;
const JEST_SIDE = /^(Expected|Received): +(\S.*)$/;
const NOT_SAME = re(`^(${VALUE}) !== (${VALUE})$`);
const PAIRS = [
  re(`expected (${VALUE}) to (?:be|equal|deeply equal|strictly equal|loosely equal) (${VALUE})(?: //.*)?$`),
  re(`expected (${VALUE}) to be close to (${VALUE}),? `),
  re(`^assert (${VALUE}) == (${VALUE})$`),
];

/** The reason as { got, wanted } when it is two plain values, or { why } in the runner's words. */
function reason(text) {
  if (!text) return {};
  for (const pair of PAIRS) {
    const m = text.match(pair);
    if (m) return { got: m[1], wanted: m[2] };
  }
  return { why: text };
}

const nameOn = (text) => {
  for (const kind of NAMES) {
    const m = text.match(kind.re);
    if (m) return { test: kind.make(m), kind };
  }
  return null;
};

/** Lines worth keeping from a test run, for util/exec.js to pick out as the output arrives. */
function isFailureLine(line) {
  const text = clean(line);
  return Boolean(nameOn(text)) || ERROR.test(text) || JEST_SIDE.test(text) || NOT_SAME.test(text);
}

/** { total, list: [{ name, got, wanted, why }] } from those lines, or null when none names a test. */
function readFailures(lines) {
  const byName = new Map();
  let open = []; // the tests the next reason belongs to
  let settled = true;
  const groups = new Set();
  for (const line of lines || []) {
    const text = clean(line);
    const named = nameOn(text);
    if (named) {
      const { test, kind: { shares, maybeGroup } } = named;
      const known = byName.get(test.name) || test;
      byName.set(test.name, Object.assign(known, test));
      if (maybeGroup) groups.add(known);
      // vitest prints one reason under several names when they all failed the same way.
      open = shares && !settled ? [...open, known] : [known];
      settled = !shares;
      continue;
    }
    settled = true;
    if (!open.length) continue;
    const error = text.match(ERROR);
    const side = text.match(JEST_SIDE);
    const differ = text.match(NOT_SAME);
    for (const test of open) {
      if (differ) Object.assign(test, { got: test.got ?? differ[1], wanted: test.wanted ?? differ[2] });
      else if (side) { const key = side[1] === 'Expected' ? 'wanted' : 'got'; test[key] = test[key] ?? side[2]; }
      else if (error && test.why === undefined && test.got === undefined) Object.assign(test, reason(error[1]));
    }
  }
  const all = [...byName.values()];
  // Only the tests in a group carry a reason, so a name without one is the group itself.
  const explained = all.filter((t) => !groups.has(t) || t.why !== undefined || t.got !== undefined);
  const list = explained.length ? explained : all;
  return list.length ? { total: list.length, list: list.slice(0, MAX_LISTED) } : null;
}

/**
 * The list for the comment: one line per test, no bullets.
 * @param {boolean} [o.old]  these are the OLD tests, so what they want is what used to be true
 */
function failureLines(failures, { old = false } = {}) {
  if (!failures || !failures.list || !failures.list.length) return [];
  const lines = failures.list.slice(0, MAX_SHOWN).map((t) => {
    const name = code(t.name, NAME_CHARS);
    if (t.got !== undefined && t.wanted !== undefined) {
      const [got, wanted] = [code(t.got, WHY_CHARS), code(t.wanted, WHY_CHARS)];
      return old ? `${name}: was ${wanted}, now ${got}` : `${name}: now ${got}, the test expects ${wanted}`;
    }
    return t.why ? `${name}: ${code(t.why, WHY_CHARS)}` : name;
  });
  const more = failures.total - lines.length;
  return more > 0 ? [...lines, `and ${more} more`] : lines;
}

module.exports = { isFailureLine, readFailures, failureLines };
