/**
 * failed-tests.js — which tests failed, and what each one got instead of what it wanted.
 *
 * "exit 1 in 3000ms" tells the owner nothing. "net pay of $5,000: now 3700, the test expects 3800"
 * is a question they can answer without reading code. The names and values come from the test
 * runner's own output, so they are the pull request's words: only ever shown inside a code span,
 * and never used to decide anything.
 *
 * A wrong line here is worse than a missing one. So a reason counts only when it comes right after
 * the test's name in the same stream, two values are compared only where the runner itself says
 * which is which, and anything else is shown in the runner's words or not at all.
 */

const { code } = require('./summary');

const MAX_CHARS = 400;   // read of any one line. It also bounds the patterns below.
const MAX_LISTED = 20;   // kept on the row
const MAX_SHOWN = 5;     // in the comment
const NAME_CHARS = 160;
const WHY_CHARS = 140;
const REACH = 8;         // lines from a name to its reason, blank ones included

const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const clean = (line) => String(line).slice(0, MAX_CHARS * 2).replace(ANSI_RE, '')
  .replace(/[\r\u2028\u2029]/g, ' ').trim().slice(0, MAX_CHARS).toWellFormed();

// A value short and plain enough to put in a sentence.
const VALUE = "(?:-?\\d(?:[\\d.,e+-]*\\d)?|'[^']{0,80}'|\"[^\"]{0,80}\"|true|false|null|undefined|NaN)";
const re = (source) => new RegExp(source);

// ── A line that names a failing test ─────────────────────────────────────────────────────────
const NODE_LIST = /^✖ failing tests:$/;
const JEST_FILE = /^FAIL\s+(\S+)(?: \([\d.]+ m?s\))?$/;
// `file` goes into telling two tests with the same name apart, and is not shown.
const NAMES = [
  // vitest: " FAIL  src/pay.test.ts > net pay > never goes below zero"
  { re: /^FAIL\s+(\S.*?) > (.+)$/, shares: true, file: (m) => m[1], make: (m) => ({ name: m[2].replace(/ > /g, ' › ') }) },
  // vitest, a file that would not load: " FAIL  src/pay.test.ts [ src/pay.test.ts ]"
  { re: /^FAIL\s+(\S+) \[ .+ \]$/, shares: true, make: (m) => ({ name: `${m[1]} (the whole file)` }) },
  // jest: "  ● net pay › never goes below zero"
  { re: /^● (?!Console$|Validation |Deprecation )(.+)$/, file: (m, last) => last, make: (m) => ({ name: m[1] }) },
  // pytest: "FAILED tests/test_pay.py::TestPay::test_net - assert 3700 == 3800". Which side is the
  // answer is up to whoever wrote the test, so the comparison is quoted as it stands. The square brackets
  // of a test run with several inputs belong to its name, and can hold " - " themselves.
  { re: /^FAILED (\S+?\.py)::(?:([^[]+?(?:\[(?:[^[\]]|\[[^[\]]*\])*\]|\[.*?\])?)|(.+?))(?: - (.+))?$/, file: (m) => m[1], make: (m) => ({ name: (m[2] || m[3]).replace(/::/g, ' › ').replace(/\[(.*)\]$/, ' ($1)'), ...(m[4] ? { why: m[4] } : {}) }) },
  // node:test: "✖ never goes below zero (2.2ms)", once as it runs and again in the list at the end.
  // As it runs a group looks the same as a test, so only the list counts, where each is one test.
  { re: /^✖ (.+) \(\d[\d.]*ms\)$/, inNodeList: true, file: (m, last, place) => place, make: (m) => ({ name: m[1] }) },
  // plain scripts, Felix's own among them: "  ✗ never goes below zero". They have no agreed way to
  // give a reason, and the next line may be about something else, so the name stands alone.
  { re: /^✗ (.+)$/, nameOnly: true, make: (m) => ({ name: m[1] }) },
];

// ── A line that says why ─────────────────────────────────────────────────────────────────────
const ERROR = /^(?:\w*Error|AssertionError)(?: \[\w+\])?: (.+)$/;
const JEST_SIDE = /^(Expected|Received): +(\S.*)$/;
// Node's assert prints its first argument, then its second. Many people write the expected one first, so
// which is the answer is anybody's guess.
const NOT_SAME = re(`^(${VALUE}) !== (${VALUE})$`);
const PAIRS = [
  re(`expected (${VALUE}) to (?:be|equal|deeply equal|strictly equal|loosely equal) (${VALUE})(?: //.*)?$`),
  re(`expected (${VALUE}) to be close to (${VALUE}),? `),
];
const isValue = (text) => re(`^${VALUE}$`).test(text);

/** The reason as { got, wanted } when the runner says which is which, or { why } in its words. */
function reason(text) {
  for (const pair of PAIRS) {
    const m = text.match(pair);
    if (m) return { got: m[1], wanted: m[2] };
  }
  return { why: text };
}

const nameOn = (text) => {
  for (const kind of NAMES) {
    const m = text.match(kind.re);
    if (m) return { test: kind.make(m), kind, m };
  }
  return null;
};

/** Lines worth keeping from a test run, for util/exec.js to pick out as the output arrives. */
function isFailureLine(line) {
  const text = clean(line);
  return Boolean(nameOn(text)) || JEST_FILE.test(text) || NODE_LIST.test(text) || ERROR.test(text) || JEST_SIDE.test(text) || NOT_SAME.test(text);
}

/** Add one stream's failing tests to `found`, by file and name. */
function readStream(lines, found, stream) {
  let open = [];     // the tests the next reason belongs to
  let namedAt = -1;  // the line the last of them was on
  let nodeList = false;
  let jestFile = '';
  let sides = {};    // jest prints the two values on separate lines
  for (const { at, text: raw } of lines) {
    const text = clean(raw);
    if (NODE_LIST.test(text)) { nodeList = true; open = []; continue; }
    if (JEST_FILE.test(text)) { jestFile = text.match(JEST_FILE)[1]; open = []; continue; }
    const named = nameOn(text);
    if (named) {
      const { test, kind, m } = named;
      if (kind.inNodeList && !nodeList) { open = []; continue; }
      const key = JSON.stringify([kind.file ? kind.file(m, jestFile, `${stream}:${at}`) : '', test.name]);
      const known = found.get(key) || test;
      found.set(key, Object.assign(known, test));
      // vitest prints one reason under several names, on lines that follow each other.
      open = kind.shares && at === namedAt + 1 ? [...open, known] : [known];
      if (kind.nameOnly) open = [];
      namedAt = at;
      sides = {};
      continue;
    }
    if (!open.length || at - namedAt > REACH) continue;
    const side = text.match(JEST_SIDE);
    if (side) sides[side[1]] = sides[side[1]] || side[2];
    const differ = text.match(NOT_SAME);
    const error = text.match(ERROR);
    let said = null;
    if (differ) said = { compared: [differ[1], differ[2]] };
    else if (error) said = reason(error[1]);
    else if (sides.Expected && sides.Received) {
      // "Expected: < 5" is a rule and not an answer, so it stays in jest's own words.
      said = isValue(sides.Expected) && isValue(sides.Received)
        ? { got: sides.Received, wanted: sides.Expected }
        : { why: `expected: ${sides.Expected}, received: ${sides.Received}` };
    }
    if (!said) continue;
    for (const test of open) {
      if (test.got !== undefined || test.compared) continue;
      // Node says "Expected values to be strictly equal:" and gives the values two lines on.
      if (said.got !== undefined || said.compared) { delete test.why; Object.assign(test, said); } else if (!test.why) test.why = said.why;
    }
  }
}

/**
 * { total, list: [{ name, got, wanted, compared, why }] }, or null when no line names a test. `atLeast` is
 * there when a stream had more lines than were kept, so the total could be short.
 * @param {{at:number, text:string}[][]} streams  the kept lines of each stream, with line numbers.
 *        A stream that was cut off ends in { cut: true }.
 */
function readFailures(streams) {
  const found = new Map();
  (streams || []).forEach((lines, stream) => readStream(lines.filter((l) => !l.cut), found, stream));
  const all = [...found.values()];
  if (!all.length) return null;
  const atLeast = streams.some((lines) => lines.some((l) => l.cut));
  return { total: all.length, ...(atLeast ? { atLeast } : {}), list: all.slice(0, MAX_LISTED) };
}

/** `code` drops < and >, which would turn "less than 5" into "5". These look the same and are inert. */
const show = (text, max) => code(String(text).replace(/<=/g, '≤').replace(/>=/g, '≥').replace(/</g, '＜').replace(/>/g, '＞'), max);

/**
 * The list for the comment: one line per test, no bullets.
 * @param {boolean} [o.old]  these are the OLD tests, so what they want is what used to be true
 */
function failureLines(failures, { old = false } = {}) {
  if (!failures || !failures.list || !failures.list.length) return [];
  const lines = failures.list.slice(0, MAX_SHOWN).map((t) => {
    const name = show(t.name, NAME_CHARS);
    if (t.got !== undefined && t.wanted !== undefined) {
      const [got, wanted] = [show(t.got, WHY_CHARS), show(t.wanted, WHY_CHARS)];
      return old ? `${name}: was ${wanted}, now ${got}` : `${name}: now ${got}, the test expects ${wanted}`;
    }
    if (t.compared) return `${name}: the two values compared were ${t.compared.map((v) => show(v, WHY_CHARS)).join(' and ')}`;
    return t.why ? `${name}: ${show(t.why, WHY_CHARS)}` : name;
  });
  const more = failures.total - lines.length;
  if (failures.atLeast) return [...lines, more > 0 ? `and at least ${more} more` : 'and there may be more'];
  return more > 0 ? [...lines, `and ${more} more`] : lines;
}

module.exports = { isFailureLine, readFailures, failureLines };
