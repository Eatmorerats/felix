/**
 * rerun.js — what the "old tests" and "planted bugs" checks share: reading git before the pull
 * request's code runs, and running the project's tests again afterwards.
 *
 * WHY READING COMES FIRST. Once install has run, everything a git command consults can have been
 * rewritten by the pull request: the config, the filters, the hooks, HEAD itself. So both checks
 * take all they need from git's object store up front and make no git call later. Names go to git
 * as arguments or on stdin, never through a shell.
 *
 * WHAT COUNTS AS "CHANGED" is git's own comparison of the old commit with the tree under test, not
 * the file list from GitHub. That list stops at 3,000 files and still names a file by its old path
 * when the base has since moved it, and either would hide an edited test.
 */

const { execFileSync } = require('child_process');
const picomatch = require('picomatch');
const { run, tail } = require('./util/exec');
const { buildCleanEnv } = require('./util/env');
const { wrapCommand } = require('./isolation');
const { isFailureLine, readFailures } = require('./failed-tests');
const { code } = require('./summary');

const MAX_LISTED = 20;     // failing tests kept on a row
const FAST_MS = 30000;     // a suite this quick is simply run again, whole
const MAX_ONE_FILES = 10;  // otherwise one test file at a time, up to this many

// ── Reading git ──────────────────────────────────────────────────────────────────────────────
function git(root, args, input) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root, env: buildCleanEnv(), input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
    maxBuffer: 128 * 1024 * 1024, timeout: 120000,
  });
}

const isBlob = (mode) => mode === '100644' || mode === '100755';

/**
 * Every file that differs between two commits: path -> { oldMode, newMode, oldSha, newSha }, with a
 * null sha on the side where there is no such file. A rename is the old path gone and a new one here.
 */
function changesBetween(root, oldSha) {
  if (!/^[0-9a-z]/i.test(String(oldSha))) throw new Error('not a commit');
  const out = git(root, ['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', `${oldSha}^{commit}`, 'HEAD^{commit}'])
    .toString('utf8').split('\0');
  const changes = new Map();
  for (let i = 0; i + 1 < out.length; i += 2) {
    const [oldMode, newMode, oldId, newId] = out[i].slice(1).split(' ');
    const id = (sha) => (/^0+$/.test(sha) ? null : sha);
    changes.set(out[i + 1], { oldMode, newMode, oldSha: id(oldId), newSha: id(newId) });
  }
  return changes;
}

/** How big each blob is, in one git process and without reading any: sha -> bytes. A missing one throws. */
function blobSizes(root, shas) {
  const want = [...new Set(shas)];
  if (!want.length) return new Map();
  const lines = git(root, ['cat-file', '--batch-check'], `${want.join('\n')}\n`).toString('latin1').split('\n');
  return new Map(want.map((sha, i) => {
    const [, type, size] = lines[i].split(' ');
    if (type !== 'blob') throw new Error(`git has no contents for ${sha.slice(0, 8)}`);
    return [sha, Number(size)];
  }));
}

/** The contents of many blobs in one git process: sha -> Buffer. A missing one throws. */
function readBlobs(root, shas) {
  const want = [...new Set(shas)];
  const found = new Map();
  if (!want.length) return found;
  const out = git(root, ['cat-file', '--batch'], `${want.join('\n')}\n`);
  let at = 0;
  for (const sha of want) {
    const eol = out.indexOf(10, at);
    const [, type, size] = out.toString('latin1', at, eol).split(' ');
    if (type !== 'blob') throw new Error(`git has no contents for ${sha.slice(0, 8)}`);
    found.set(sha, out.subarray(eol + 1, eol + 1 + Number(size)));
    at = eol + 1 + Number(size) + 1;
  }
  return found;
}

/** The names at the top of a commit's tree, with the blob each holds. */
function filesAt(root, sha, { all = false, only } = {}) {
  const names = new Map();
  for (const line of git(root, ['ls-tree', '-z', '--full-tree', ...(all ? ['-r'] : []), `${sha}^{commit}`, ...(only ? ['--', only] : [])]).toString('utf8').split('\0')) {
    const m = line.match(/^(\d+) blob ([0-9a-f]+)\t([\s\S]+)$/);
    if (m && isBlob(m[1])) names.set(m[3], m[2]);
  }
  return names;
}

// ── Which files are tests ────────────────────────────────────────────────────────────────────
const USUAL_TESTS = '**/*.{test,spec}.*';
const TEST_DIRS = /(^|\/)(tests?|__tests__|specs?|__snapshots__|__mocks__|mocks|__fixtures__|fixtures)\//i;
const TEST_SETUP = /(^|\/)(conftest\.py|(jest|vitest)\.setup\.[^/]+|setupTests\.[^/]+|test-(setup|utils)\.[^/]+)$/;

/**
 * A matcher for test files, from the BASE branch's file pattern, never the pull request's. One that
 * also matches ordinary source is dropped: Rust's is "every .rs file", and rolling THOSE back would
 * test the old program with the old tests and always pass.
 *
 * The usual test names always count as well. A repo may keep its pattern narrow because it also picks
 * the files `testOne` is given, and an edited test outside it would otherwise go unmentioned.
 */
function testMatcher(pattern) {
  const usual = picomatch(USUAL_TESTS);
  const m = picomatch(pattern || USUAL_TESTS);
  const all = ['src/lib.rs', 'src/index.js', 'src/index.ts', 'src/main.py', 'main.go'].some((f) => m(f));
  return (file) => usual(file) || (!all && m(file));
}

/** A test, or something tests lean on: a helper, a fixture, a snapshot, a setup file. */
const inTestTree = (file, isTest) => isTest(file) || TEST_DIRS.test(file) || TEST_SETUP.test(file);

// ── Words for the report ─────────────────────────────────────────────────────────────────────
/**
 * A file name for the comment. The pull request chose it, so it goes in a code span: it cannot become a
 * link, ping anybody, or read as something Felix said.
 */
const shown = (file) => code(file, 120);

function nameSome(names, max = 5) {
  const more = names.length > max ? ` and ${names.length - max} more` : '';
  return `${names.slice(0, max).join(', ')}${more}`;
}

// Added to a row when Felix could not undo its own change to the folder.
const NOT_BACK = 'A file could not be put back afterwards, so nothing more is run in this folder';

const row = (name, status, detail, output = '') => ({ name, tier: 1, status, hard: false, detail, output });

// ── Running the tests again ──────────────────────────────────────────────────────────────────
/** A name every shell takes as it stands, and no program reads as an option. */
const isPlain = (file) => /^(?!-)[A-Za-z0-9_@./+,=-]+$/.test(file);

/**
 * The testOne command for one file, or null when the name cannot safely go into a command. Spaces and
 * ( ) [ ] are quoted, which both kinds of shell take literally inside quotes. Every other odd
 * character is refused, and so is a `{file}` that sits part-way through quotes of its own.
 */
function oneFile(testOne, file, platform = process.platform) {
  if (!testOne.trim()) return null;
  if (isPlain(file)) return testOne.split('{file}').join(file);
  if (!/^(?!-)[A-Za-z0-9_@./+,=()[\] -]+$/.test(file)) return null;
  const parts = testOne.split('{file}');
  const quote = platform === 'win32' ? '"' : "'";
  let out = parts[0];
  for (let i = 1; i < parts.length; i++) {
    const inside = (out.match(/["']/g) || []).length % 2 === 1;
    const wrapped = inside && /["']$/.test(out) && parts[i][0] === out[out.length - 1];
    if (inside && !wrapped) return null;
    out += (wrapped ? file : quote + file + quote) + parts[i];
  }
  return out;
}

/**
 * What has to run before the tests, every time a file has changed: the setup step, then the build, in
 * tier1.js's order. The tests may run a copy that one of them makes, and a copy left from last time
 * would answer for the old files. Nothing after a failed one runs.
 */
function setupSteps({ preTest, smoke }, { timeouts, smokeMs }) {
  return [[preTest, timeouts.testMs || 600000], [smoke, smokeMs || 60000]]
    .filter(([cmd]) => (cmd || '').trim())
    .map(([cmd, timeoutMs]) => ({ cmd, timeoutMs, first: true }));
}

/**
 * The failing tests of several commands as one list, in the shape failed-tests.js gives for one. A
 * command that failed without naming a test (null) means the count could be short, so it says so.
 */
function joinFailures(lists) {
  const read = lists.filter(Boolean);
  if (!read.length) return null;
  const atLeast = read.length < lists.length || read.some((f) => f.atLeast);
  return {
    total: read.reduce((sum, f) => sum + f.total, 0),
    ...(atLeast ? { atLeast } : {}),
    list: read.flatMap((f) => f.list).slice(0, MAX_LISTED),
  };
}

/**
 * Run commands in turn, jailed and without network exactly like the test step, until one fails or
 * all are done.
 *
 * @param {Array<{cmd:string, timeoutMs:number, first?:boolean}>} steps  nothing follows a failed `first`
 * @param {number} [limitMs]  a ceiling on the whole lot, on top of each step's own
 * @returns {Promise<{ok:boolean, failed:Array, timedOut:boolean, outOfTime:boolean, stuck:boolean,
 *   how:string, output:string, ms:number, failures?:object}>}
 *   `failed` holds the steps that did not pass, and `how` says what happened to the first.
 *   `outOfTime`: cut off by limitMs, not by a step's own limit. `stuck`: a step timed out under docker,
 *   where the container may still be running, so the caller must not write to the sandbox again.
 *   `failures`: with `nameFailures`, which tests failed and what each got, for the comment only.
 */
async function runSteps(steps, { cwd, env, isolation, limitMs = Infinity, keepGoing = false, nameFailures = false }) {
  const started = Date.now();
  const said = { good: [], bad: [] };
  const failed = [];
  const named = [];
  let bad = null;
  let outOfTime = false;
  let stuck = false;
  for (const step of steps) {
    const left = limitMs - (Date.now() - started);
    if (left <= 0) {
      failed.push(step);
      if (!bad) bad = { timedOut: true, how: 'the time allowed ran out' };
      outOfTime = true;
      break;
    }
    const ms = Math.min(step.timeoutMs, left);
    const r = await run(wrapCommand(step.cmd, { isolation, cwd, network: 'deny' }), { cwd, env, timeoutMs: ms, ...(nameFailures ? { keepFailure: isFailureLine } : {}) });
    const ok = r.code === 0 && !r.timedOut;
    said[ok ? 'good' : 'bad'].push(r.combined);
    if (ok) continue;
    failed.push(step);
    if (nameFailures) named.push(readFailures(r.failureLines));
    if (!bad) bad = { timedOut: r.timedOut, how: r.timedOut ? `timed out after ${ms}ms` : `exit ${r.code} in ${r.durationMs}ms` };
    outOfTime = r.timedOut && ms < step.timeoutMs;
    stuck = r.timedOut && isolation.mode === 'docker';
    if (!keepGoing || step.first || outOfTime || stuck) break;
  }
  // Failures last, because the end is what survives the cut.
  const output = tail([...said.good, ...said.bad].join('\n'), 4000);
  return { ok: !bad, failed, timedOut: false, how: '', ...bad, outOfTime, stuck, output, ms: Date.now() - started, ...(nameFailures ? { failures: joinFailures(named) } : {}) };
}

module.exports = {
  FAST_MS, MAX_ONE_FILES, isBlob, changesBetween, readBlobs, blobSizes, filesAt, testMatcher, inTestTree,
  shown, nameSome, NOT_BACK, row, isPlain, oneFile, setupSteps, joinFailures, runSteps,
};
