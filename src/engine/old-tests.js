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
 * What it cannot check: a test switched off in a test runner's settings, which it says when it sees
 * them edited, or in a script the test script calls, which it does not notice.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { detect, merge, CONFIG_FILENAME } = require('./config');
const { createSwap, SwapError } = require('./swap');
const {
  MAX_ONE_FILES, isBlob, readBlobs, rootFiles, inTestTree, shown, nameSome, row, isPlain, oneFile, runSteps,
} = require('./rerun');
const { logger } = require('./util/logger');

const NAME = 'old tests';
const MAX_TOTAL_MS = 600000;
// Said this way round so nobody reads it as the old tests being fine.
const NOT_TWICE = "the old tests failed, but so do this change's own tests when run a second time in the same folder, so this check cannot tell anything";
const TOO_SLOW = 'did not run: the whole suite is too slow to run twice';
const OUT_OF_TIME = 'no answer: the time allowed for running the old tests ran out';

// Files that say which tests run and how. Rolling them back could break an honest change.
const RUNNER_SETTINGS = /(^|\/)((vitest|jest|playwright)\.config\.[^/]+|vitest\.workspace\.[^/]+|pytest\.ini)$/;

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

/**
 * The config a commit had, worked out the way loadConfig does it. Asked of both sides every time, not
 * only when felix.config.json changed: a detected command changes with package.json or a lock file.
 */
function configAt(root, sha) {
  const at = rootFiles(root, sha);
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
 *
 * `before` and `after` are the config at the old commit and at this one. `isTest` comes from `before`. The pull request's own idea of
 * which files are tests is never asked: naming a source file there would roll that file back too, and
 * the old program with the old tests always passes.
 */
function planOldTests({ root, changes, config, before, after, isTest }) {
  const was = before.commands || {};
  const now = after.commands || {};
  const changed = (k) => Boolean(was[k]) && was[k] !== now[k];
  const command = (k) => (changed(k) ? was[k] : (config.commands || {})[k]) || '';
  let commandChanged = changed('test') || changed('preTest');

  const existing = [];
  const added = [];
  const manifests = [];
  const settings = [];
  for (const [file, c] of changes) {
    if (RUNNER_SETTINGS.test(file)) settings.push([file, c]);
    else if (inTestTree(file, isTest)) {
      if (c.oldSha) existing.push([file, c]);
      else if (isTest(file)) added.push(file);
    } else if (path.posix.basename(file) === 'package.json' && isBlob(c.oldMode) && isBlob(c.newMode)) {
      manifests.push([file, c]);
    }
  }
  const odd = existing.find(([, c]) => !isBlob(c.oldMode));
  if (odd) throw new Error(`${shown(odd[0])} was not an ordinary file`);

  const blobs = readBlobs(root, [...existing, ...manifests, ...settings]
    .flatMap(([, c]) => [isBlob(c.oldMode) && c.oldSha, isBlob(c.newMode) && c.newSha].filter(Boolean)));
  const same = (c) => isBlob(c.oldMode) && isBlob(c.newMode) && sameText(blobs.get(c.oldSha), blobs.get(c.newSha));
  const put = [];
  const edited = [];
  const gone = new Set();
  const unchecked = settings.filter(([, c]) => !same(c)).map(([file]) => file);
  for (const [file, c] of existing) {
    if (same(c)) continue;
    edited.push(file);
    if (!c.newSha) gone.add(file);
    put.push({ file, data: blobs.get(c.oldSha), mode: c.oldMode === '100755' ? 0o755 : 0o644 });
  }
  for (const [file, c] of manifests) {
    const old = parse(blobs.get(c.oldSha));
    const head = parse(blobs.get(c.newSha));
    if (!old || !head) continue;
    if (['jest', 'vitest'].some((k) => JSON.stringify(old[k]) !== JSON.stringify(head[k]))) unchecked.push(file);
    if (JSON.stringify(old.scripts) === JSON.stringify(head.scripts)) continue;
    if (testScriptChanged(old, head)) commandChanged = true;
    put.push({ file, data: Buffer.from(`${JSON.stringify({ ...head, scripts: old.scripts }, null, 2)}\n`) });
  }
  // Not rolled back: old settings may not suit the new code. So say it was seen and not checked.
  const note = unchecked.length ? `this change edits test-runner settings (${nameSome(unchecked.map(shown))}), which Felix cannot check` : '';
  if (!edited.length && !commandChanged) return note ? { skip: note } : null;
  for (const file of added) put.push({ file, data: null });
  return {
    put, edited, gone, commandChanged, isTest, note,
    test: command('test'), testOne: command('testOne'), preTest: command('preTest'),
  };
}

const renames = (files) => new Map((files || []).filter((f) => f.previous_filename && f.status === 'renamed').map((f) => [f.previous_filename, f.filename]));

/** The project's own setup step before its tests, when it has one. Nothing after it runs if it fails. */
const setupStep = (cmd, timeouts) => ((cmd || '').trim() ? [{ cmd, timeoutMs: timeouts.testMs || 600000, first: true }] : []);

/**
 * What to run: the whole suite when it is quick, or when the command itself changed, because nothing
 * smaller tests a command. Otherwise the edited files, one at a time. `left` says what was left out.
 */
function stepsFor(plan, { fast, timeouts, targeted, files, workdir }) {
  if (fast || plan.commandChanged) return { whole: true, steps: [{ cmd: plan.test, timeoutMs: timeouts.testMs || 600000 }], left: [] };
  const renamedTo = renames(files);
  const now = (file) => (targeted.get(renamedTo.get(file) || file) || targeted.get(file) || {}).status;
  // Under a workdir, testOne may not understand a path from the repo root, so it has to have worked
  // once in this run. The same goes for a name the shell needs quoted.
  const works = ['', '.'].includes((workdir || '').trim()) || [...targeted.values()].some((t) => t.status === 'pass');
  const tests = plan.testOne.trim() && works ? plan.edited.filter(plan.isTest) : [];
  const left = [];
  const drop = (n, why) => { if (n > 0) left.push(`${n} ${why}`); };
  // One that fails in its NEW form too says nothing about the old one.
  const usable = tests.filter((f) => now(f) !== 'fail');
  const named = usable.filter((f) => oneFile(plan.testOne, f) && (isPlain(f) || now(f) === 'pass'));
  const chosen = named.slice(0, MAX_ONE_FILES);
  if (tests.length) {
    drop(plan.edited.length - tests.length, 'that other tests use, which need the whole suite');
    drop(tests.length - usable.length, 'that also fail as they are now');
    drop(usable.length - named.length, 'with a name that is not safe to put in a command');
    drop(named.length - chosen.length, `over the limit of ${MAX_ONE_FILES}`);
  }
  return { whole: false, left, steps: chosen.map((f) => ({ file: f, cmd: oneFile(plan.testOne, f), timeoutMs: timeouts.testOneMs || 180000 })) };
}

/**
 * The old tests failed. Is that news about the change, or do these tests just not pass twice in one
 * folder? Asked of the pull request's OWN tests, which passed the first time, in the same shape: the
 * whole suite, or the same files one at a time. The files must be back in place first.
 * @returns {Promise<object>} the run that settled it. `ok` means the failure stands.
 */
async function ownTestsAgain(plan, { whole, failed }, ctx, go) {
  const setup = setupStep(ctx.preTest, ctx.timeouts);
  if (whole) return go([...setup, { cmd: ctx.test, timeoutMs: ctx.timeouts.testMs || 600000 }]);
  let last = setup.length ? await go(setup) : { ok: true };
  const renamedTo = renames(ctx.files);
  for (const { file } of last.ok ? failed : []) {
    const own = plan.gone.has(file) ? renamedTo.get(file) : file;
    const cmd = own && plan.isTest(own) && oneFile(ctx.testOne || '', own);
    // A deleted test has no version of its own to ask, and nor has the setup step: the failure stands.
    if (!cmd) return { ok: true };
    last = await go([{ cmd, timeoutMs: ctx.timeouts.testOneMs || 180000 }]);
    if (last.ok || last.outOfTime || last.stuck) break; // one failure that means something is enough
  }
  return last;
}

// Moving one of these breaks no test.
const NOT_CODE = /\.(mdx?|txt|rst|png|jpe?g|gif|svg|ico)$/i;

/** An old test looks for a file where it used to be, so a move alone is enough to fail it. */
function movedNote(plan, files) {
  const n = [...renames(files).keys()].filter((f) => !NOT_CODE.test(f) && !inTestTree(f, plan.isTest)).length;
  if (!n) return '';
  return ` This change also moves ${n} source file${n === 1 ? '' : 's'}, and a moved file can be the reason: the old tests still look for it in its old place.`;
}

/**
 * A pass claims only what happened. The command may do no more than compile, so "the old tests still
 * pass" would be a guess.
 */
function describe(plan, r, { whole, left }, changedFiles) {
  const n = plan.edited.length;
  const names = nameSome(plan.edited.map(shown));
  const files = n === 1 ? 'test file' : 'test files';
  if (r.ok) {
    const command = plan.commandChanged ? 'the old test command' : whole ? 'the test command' : 'the one-file test command';
    return n
      ? `${command} still succeeds with the old version${n === 1 ? '' : 's'} of the ${n} ${files} this change edited put back (${names})`
      : 'the old test command still succeeds with the new code';
  }
  const note = whole ? '' : ` (${['one file at a time, as the whole suite is too slow to run twice', left.length && `left out ${left.join(', ')}`].filter(Boolean).join('; ')})`;
  const what = n
    ? `the old version${n === 1 ? '' : 's'} of ${n} changed ${files} fail${n === 1 ? 's' : ''} with the new code${plan.commandChanged ? ', run with the old test command' : ''}`
    : 'the tests fail when run with the old test command';
  return `${what} (${r.how})${note}. Right if the behaviour was meant to change; a warning sign if not.${movedNote(plan, changedFiles)}`
    + (n ? ` Files: ${names}` : '');
}

/**
 * Put the old tests in place, run them, and put everything back.
 *
 * @param {boolean} [ctx.more]  another check will use this folder afterwards
 * @returns {Promise<{row:object, clean:boolean}>} `clean` is false when the folder is not as it was,
 *   or cannot safely be touched again
 */
async function runOldTests(plan, ctx) {
  const work = stepsFor(plan, ctx);
  const say = (status, detail, output) => row(NAME, status, plan.note ? `${detail}${/[.!]$/.test(detail) ? ' Also, ' : '; also, '}${plan.note}` : detail, output);
  if (!work.steps.length) return { row: say('skip', [TOO_SLOW, work.left.length && `left out ${work.left.join(', ')}`].filter(Boolean).join('; ')), clean: true };
  logger.step('T1', `${NAME}: ${plan.edited.length} edited test file(s)${plan.commandChanged ? ', and the test command changed' : ''}`);

  // One limit on everything below, so a slow suite cannot be made to run for ever.
  const end = Date.now() + Math.min(MAX_TOTAL_MS, 3 * (ctx.timeouts.testMs || MAX_TOTAL_MS));
  const go = (steps, opts) => runSteps(steps, { ...ctx, ...opts, limitMs: end - Date.now() });
  const swap = createSwap(ctx.root);
  let ran = null;
  let problem = null;
  let clean = true;
  try {
    // Removals first: on a disk that ignores case, a file renamed only by case is the same file.
    for (const p of [...plan.put].sort((a, b) => (a.data ? 1 : 0) - (b.data ? 1 : 0))) swap.put(p.file, p.data, p.mode);
    // The setup step again, now with the old files: it may build the copy the tests really run.
    ran = await go([...setupStep(plan.preTest, ctx.timeouts), ...work.steps], { keepGoing: true, nameFailures: true });
  } catch (e) {
    logger.warn(`${NAME}: ${e.message}`);
    problem = e;
  }
  // Which answers changed is what a person needs to decide. For the comment: the judge never sees it.
  const warn = (detail) => ({ ...say('fail', detail, ran.output), ...(ran.failures ? { failures: ran.failures } : {}) });
  if (ran && ran.stuck && ran.outOfTime) return { row: say('skip', OUT_OF_TIME), clean: false };
  if (ran && ran.stuck) {
    // A container that outlived its time limit could swap a folder for a link while Felix writes, so
    // the files stay as they are. The whole folder is thrown away at the end of the run anyway.
    return { row: warn(`${describe(plan, ran, work, ctx.files)}. It ran under docker and may still be running, so nothing more was done in this folder`), clean: false };
  }
  try { swap.restore(); } catch (e) {
    clean = false;
    logger.warn(`${NAME}: ${e.message}`);
  }
  if (!ran) {
    return { row: say('skip', problem instanceof SwapError
      ? 'did not run: could not put the old tests in place safely'
      : 'did not run: Felix hit a problem running them'), clean };
  }

  let result;
  let again = null;
  if (ran.outOfTime) result = say('skip', OUT_OF_TIME);
  else if (ran.ok && work.left.length) result = say('skip', `no answer: the edited test files that were run succeed in their old form, but not all could be run (left out ${work.left.join(', ')})`);
  else if (ran.ok) result = say('pass', describe(plan, ran, work, ctx.files), ran.output);
  else {
    // Only with every file back: otherwise it would not be the pull request's own tests that ran.
    if (clean) again = await ownTestsAgain(plan, { whole: work.whole, failed: ran.failed }, ctx, go);
    if (!again || again.ok) result = warn(describe(plan, ran, work, ctx.files));
    else result = say('skip', again.outOfTime ? OUT_OF_TIME : NOT_TWICE);
    if (again && again.stuck) clean = false;
  }
  // Whatever the setup step builds was built from the old files. Rebuild it for the next check.
  if (clean && ctx.more && !again) {
    const setup = setupStep(ctx.preTest, ctx.timeouts);
    if (setup.length && !(await go(setup)).ok) clean = false;
  }
  return { row: result, clean };
}

module.exports = { configAt, planOldTests, runOldTests, NAME };
