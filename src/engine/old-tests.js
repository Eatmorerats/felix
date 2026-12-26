/**
 * old-tests.js — do the tests as they were BEFORE this pull request still pass on the new code?
 *
 * WHY. Felix runs the tests the pull request ships. So a change that breaks something and also
 * edits, deletes, skips or loosens the test that would have caught it comes out green, and only an
 * AI's reading of the diff stands in the way. Running the old tests is a fact instead.
 *
 * It is a question for a person, never a verdict. An honest change of behaviour fails its old tests
 * too, and no program can tell the two apart, so this row is soft and says both readings.
 *
 * There is no row at all unless the change touched an existing test file or the way tests are run,
 * so an ordinary pull request looks exactly as it did before this check existed.
 *
 * What it cannot see: a test switched off from somewhere that is neither, such as a test runner's
 * own config file, or a script the test script calls in another file.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { detect, merge, CONFIG_FILENAME } = require('./config');
const { createSwap, SwapError } = require('./swap');
const {
  isBlob, readBlobs, rootFiles, testMatcher, inTestTree, shown, nameSome, row, oneByOne, runSteps,
} = require('./rerun');
const { logger } = require('./util/logger');

const NAME = 'old tests';
const DEFAULT_PATTERN = '**/*.{test,spec}.*';
const TOO_SLOW = 'did not run: the whole suite is too slow to run twice';

// Every file detect() looks at. Copied out of the old commit, so an old config that left the
// commands to detection gives the commands it really gave.
const MANIFESTS = [
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'tsconfig.json',
  'pyproject.toml', 'requirements.txt', 'requirements-dev.txt', 'dev-requirements.txt', 'setup.py', 'setup.cfg',
  'pytest.ini', 'go.mod', 'Cargo.toml',
];

function parse(buf) {
  try {
    const v = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

/** The config the old commit had, worked out the way loadConfig does it. */
function oldConfig(root, oldSha) {
  const at = rootFiles(root, oldSha);
  const names = [CONFIG_FILENAME, ...MANIFESTS].filter((n) => at.has(n));
  const blobs = readBlobs(root, names.map((n) => at.get(n)));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'felix-old-config-'));
  try {
    for (const n of names) if (n !== CONFIG_FILENAME) fs.writeFileSync(path.join(dir, n), blobs.get(at.get(n)));
    const own = at.has(CONFIG_FILENAME) ? parse(blobs.get(at.get(CONFIG_FILENAME))) : null;
    return merge(detect(dir), own);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const sameText = (a, b) => {
  const plain = (buf) => buf.toString('latin1').replace(/\r(?=\n|$)/g, '');
  return a.equals(b) || plain(a) === plain(b);
};

/** Did a script with "test" in its name change or go? Adding one is not a change. */
function testScriptChanged(before, after) {
  const now = after.scripts || {};
  return Object.entries(before.scripts || {})
    .some(([name, cmd]) => /test/i.test(name) && JSON.stringify(cmd) !== JSON.stringify(now[name]));
}

/**
 * Decide, before any of the pull request's code runs, whether there is anything to check, and read
 * all that will be needed. Null when there is not. Throws when git cannot be read.
 */
function planOldTests({ root, oldSha, changes, config }) {
  const now = config.commands || {};
  // felix.config.json's commands come from the pull request, so its old copy is asked too: for the
  // old commands, and for the old idea of which files are tests.
  const before = changes.has(CONFIG_FILENAME) ? oldConfig(root, oldSha) : null;
  const was = (before && before.commands) || now;
  const isTest = testMatcher((config.test && config.test.filePattern) || DEFAULT_PATTERN, before && before.test && before.test.filePattern);
  let commandChanged = ['test', 'testOne'].some((k) => was[k] && was[k] !== now[k]);

  const existing = [];
  const added = [];
  const manifests = [];
  for (const [file, c] of changes) {
    if (inTestTree(file, isTest)) {
      if (c.oldSha) existing.push([file, c]);
      else if (isTest(file)) added.push(file);
    } else if (path.posix.basename(file) === 'package.json' && isBlob(c.oldMode) && isBlob(c.newMode)) {
      manifests.push([file, c]);
    }
  }
  const odd = existing.find(([, c]) => !isBlob(c.oldMode));
  if (odd) throw new Error(`${shown(odd[0])} was not an ordinary file`);

  const blobs = readBlobs(root, [...existing, ...manifests]
    .flatMap(([, c]) => (isBlob(c.newMode) ? [c.oldSha, c.newSha] : [c.oldSha])));
  const put = [];
  const edited = [];
  for (const [file, c] of existing) {
    const data = blobs.get(c.oldSha);
    if (isBlob(c.newMode) && sameText(data, blobs.get(c.newSha))) continue;
    edited.push(file);
    put.push({ file, data, mode: c.oldMode === '100755' ? 0o755 : 0o644 });
  }
  for (const [file, c] of manifests) {
    const old = parse(blobs.get(c.oldSha));
    const head = parse(blobs.get(c.newSha));
    if (!old || !head || JSON.stringify(old.scripts) === JSON.stringify(head.scripts)) continue;
    if (testScriptChanged(old, head)) commandChanged = true;
    put.push({ file, data: Buffer.from(`${JSON.stringify({ ...head, scripts: old.scripts }, null, 2)}\n`) });
  }
  if (!edited.length && !commandChanged) return null;
  for (const file of added) put.push({ file, data: null });
  return { put, edited, commandChanged, isTest, test: was.test || now.test, testOne: was.testOne || now.testOne || '' };
}

/** What to run: the whole suite when it is quick, else the edited files that can say something. */
function stepsFor(plan, { fast, timeouts, targeted, files, workdir }) {
  if (fast) return { steps: [{ cmd: plan.test, timeoutMs: timeouts.testMs || 600000 }], notes: [] };
  const renamedTo = new Map((files || []).filter((f) => f.previous_filename).map((f) => [f.previous_filename, f.filename]));
  const now = (file) => targeted.get(renamedTo.get(file) || file) || targeted.get(file);
  // One that fails in its NEW form too says nothing about the old one. Under a workdir, testOne may
  // not understand a path from the repo root, so it has to have worked once in this run.
  const works = ['', '.'].includes((workdir || '').trim()) || [...targeted.values()].some((t) => t.status === 'pass');
  const tests = plan.testOne.trim() && works ? plan.edited.filter(plan.isTest) : [];
  const usable = tests.filter((f) => !now(f) || now(f).status !== 'fail');
  const { files: chosen, notes } = oneByOne(usable);
  if (usable.length < tests.length) notes.push(`left out ${tests.length - usable.length} that also fail as they are now`);
  return {
    steps: chosen.map((f) => ({ cmd: plan.testOne.split('{file}').join(f), timeoutMs: timeouts.testOneMs || 180000 })),
    notes: chosen.length ? ['one file at a time, as the whole suite is too slow to run twice', ...notes] : notes,
  };
}

function describe(plan, r, notes) {
  const n = plan.edited.length;
  const files = n === 1 ? 'test file' : 'test files';
  const note = notes.length ? ` (${notes.join('; ')})` : '';
  const oldCommand = plan.commandChanged ? ', run with the old test command' : '';
  if (r.ok) {
    return n
      ? `the ${n} ${files} this change edited still ${n === 1 ? 'passes in its' : 'pass in their'} old form${oldCommand}${note}`
      : `the tests still pass when run with the old test command${note}`;
  }
  const what = n
    ? `the old version${n === 1 ? '' : 's'} of ${n} changed ${files} fail${n === 1 ? 's' : ''} with the new code${oldCommand}`
    : 'the tests fail when run with the old test command';
  return `${what} (${r.how})${note}. Right if the behaviour was meant to change; a warning sign if not.`
    + (n ? ` Files: ${nameSome(plan.edited.map(shown))}` : '');
}

/**
 * Put the old tests in place, run them, and put everything back.
 * @returns {Promise<{row:object, clean:boolean}>} `clean` is false when a file could not be put back
 */
async function runOldTests(plan, ctx) {
  const { steps, notes } = stepsFor(plan, ctx);
  if (!steps.length) return { row: row(NAME, 'skip', [TOO_SLOW, ...notes].join('; ')), clean: true };
  logger.step('T1', `${NAME}: ${plan.edited.length} edited test file(s)${plan.commandChanged ? ', and the test command changed' : ''}`);
  let result;
  let clean = true;
  const swap = createSwap(ctx.root);
  try {
    // Removals first: on a disk that ignores case, a file renamed only by case is the same file.
    for (const p of [...plan.put].sort((a, b) => (a.data ? 1 : 0) - (b.data ? 1 : 0))) swap.put(p.file, p.data, p.mode);
    const r = await runSteps(steps, { ...ctx, keepGoing: true });
    result = row(NAME, r.ok ? 'pass' : 'fail', describe(plan, r, notes), r.output);
  } catch (e) {
    logger.warn(`${NAME}: ${e.message}`);
    result = row(NAME, 'skip', e instanceof SwapError
      ? 'did not run: could not put the old tests in place safely'
      : 'did not run: Felix hit a problem running them');
  } finally {
    try { swap.restore(); } catch (e) {
      clean = false;
      logger.warn(`${NAME}: ${e.message}`);
    }
  }
  return { row: result, clean };
}

module.exports = { planOldTests, runOldTests, NAME };
