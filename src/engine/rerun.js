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
function rootFiles(root, sha) {
  const names = new Map();
  for (const line of git(root, ['ls-tree', '-z', '--full-tree', `${sha}^{commit}`]).toString('utf8').split('\0')) {
    const m = line.match(/^(\d+) blob ([0-9a-f]+)\t([\s\S]+)$/);
    if (m && isBlob(m[1])) names.set(m[3], m[2]);
  }
  return names;
}

// ── Which files are tests ────────────────────────────────────────────────────────────────────
const TEST_DIRS = /(^|\/)(tests?|__tests__|specs?|__snapshots__|__mocks__|__fixtures__|fixtures)\//i;
const TEST_SETUP = /(^|\/)(conftest\.py|(jest|vitest)\.setup\.[^/]+|setupTests\.[^/]+)$/;

/**
 * A matcher for test files, from the config's file patterns. One that also matches ordinary source
 * is dropped: Rust's is "every .rs file", and rolling THOSE back would test the old program with
 * the old tests and always pass.
 */
function testMatcher(...patterns) {
  const real = [...new Set(patterns.filter(Boolean))].map((p) => picomatch(p))
    .filter((m) => !['src/lib.rs', 'src/index.js', 'src/index.ts', 'src/main.py', 'main.go'].some((f) => m(f)));
  return (file) => real.some((m) => m(file));
}

/** A test, or something tests lean on: a helper, a fixture, a snapshot, a setup file. */
const inTestTree = (file, isTest) => isTest(file) || TEST_DIRS.test(file) || TEST_SETUP.test(file);

// ── Words for the report ─────────────────────────────────────────────────────────────────────
/** A file name safe to print in a comment. The pull request chose it, so no `@` to ping people with. */
const shown = (file) => file.replace(/[^\w./+,=\- ]/g, '?').slice(0, 120);

function nameSome(names, max = 5) {
  const more = names.length > max ? ` and ${names.length - max} more` : '';
  return `${names.slice(0, max).join(', ')}${more}`;
}

const row = (name, status, detail, output = '') => ({ name, tier: 1, status, hard: false, detail, output });

// ── Running the tests again ──────────────────────────────────────────────────────────────────
/**
 * The files that can be handed to testOne, and a note about any that cannot. The name goes into a
 * shell command, so an unusual one is left out rather than quoted, as is one that reads as an option.
 */
function oneByOne(files) {
  const plain = files.filter((f) => /^(?!-)[A-Za-z0-9_@./+,=-]+$/.test(f));
  const notes = [];
  if (plain.length < files.length) notes.push(`left out ${files.length - plain.length} with unusual characters in the name`);
  if (plain.length > MAX_ONE_FILES) notes.push(`only the first ${MAX_ONE_FILES} of ${plain.length}`);
  return { files: plain.slice(0, MAX_ONE_FILES), notes };
}

/**
 * Run commands in turn, jailed and without network exactly like the test step, until one fails or
 * all are done.
 *
 * @param {Array<{cmd:string, timeoutMs:number}>} steps
 * @param {number} [limitMs]  a ceiling on the whole lot, on top of each step's own
 * @returns {Promise<{ok:boolean, timedOut:boolean, how:string, output:string, ms:number}>}
 */
async function runSteps(steps, { cwd, env, isolation, limitMs = Infinity, keepGoing = false }) {
  const started = Date.now();
  const said = { good: [], bad: [] };
  let bad = null;
  for (const { cmd, timeoutMs } of steps) {
    const ms = Math.max(1, Math.min(timeoutMs, limitMs - (Date.now() - started)));
    const r = await run(wrapCommand(cmd, { isolation, cwd, network: 'deny' }), { cwd, env, timeoutMs: ms });
    const ok = r.code === 0 && !r.timedOut;
    said[ok ? 'good' : 'bad'].push(r.combined);
    if (!ok && !bad) bad = { timedOut: r.timedOut, how: r.timedOut ? `timed out after ${ms}ms` : `exit ${r.code} in ${r.durationMs}ms` };
    if (!ok && !keepGoing) break;
  }
  // Failures last, because the end is what survives the cut.
  const output = tail([...said.good, ...said.bad].join('\n'), 4000);
  return { ok: !bad, timedOut: false, how: '', ...bad, output, ms: Date.now() - started };
}

module.exports = {
  FAST_MS, isBlob, changesBetween, readBlobs, rootFiles, testMatcher, inTestTree,
  shown, nameSome, row, oneByOne, runSteps,
};
