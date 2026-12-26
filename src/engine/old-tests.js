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
 * A PASS HAS TO BE EARNED, because "it exited 0" is also what a command says when it never looked at
 * these files. So each old test is then broken on purpose, and the command has to fail for it.
 *
 * The answer itself always comes from a run with the build in it. Only the breaking may go without,
 * because a build is slow: when a break is noticed with no build, that file is not only read from a
 * copy. A linter in the test command notices a break too, which is why that alone is never an answer.
 *
 * What it cannot check: a test switched off in a test runner's settings, so when those were edited it
 * never says pass, or in a file the test script calls, which it does not notice.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { detect, merge, CONFIG_FILENAME } = require('./config');
const { createSwap, SwapError } = require('./swap');
const { breakFile, PROSE, DATA } = require('./break-file');
const { reached, reachedScriptChanged } = require('./npm-scripts');
const {
  MAX_ONE_FILES, isBlob, readBlobs, filesAt, inTestTree, shown, nameSome, NOT_BACK, row, isPlain, oneFile, setupSteps, runSteps,
} = require('./rerun');
const { logger } = require('./util/logger');

const NAME = 'old tests';
const MAX_TOTAL_MS = 600000;
const MAX_BREAKS = 5; // runs spent on earning a pass
// Said this way round so nobody reads it as the old tests being fine.
const NOT_TWICE = "the old tests failed, but so do this change's own tests when run a second time in the same folder, so this check cannot tell anything";
const TOO_SLOW = 'did not run: the whole suite is too slow to run twice';
const OUT_OF_TIME = 'no answer: the time allowed for running the old tests ran out';

// Files that say which tests run and how. Rolling them back could break an honest change.
const RUNNER_SETTINGS = /(^|\/)((vitest|jest|playwright)\.config\.[^/]+|vitest\.workspace\.[^/]+|pytest\.ini|tox\.ini|\.mocharc\.[^/]+)$/;
// These hold other things too, so only the part about tests counts.
const VITE = /(^|\/)vite\.config\.[^/]+$/;
// Any mention, since the settings can also arrive as `{ plugins, test }`. Only "latest" is not one.
const VITE_TEST = /(?<!la)test/i;
const SHARED_SETTINGS = /(^|\/)(pyproject\.toml|setup\.cfg|vite\.config\.[^/]+)$/;
// Both settings and test support. An old one is put back like any other test file, but a new one stays.
const CONFTEST = /(^|\/)conftest\.py$/;
const PACKAGE_SETTINGS = ['jest', 'vitest', 'mocha', 'ava'];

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
  const at = filesAt(root, sha);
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

/**
 * The lines of a shared settings file that are about tests: the pytest and tox parts, so a dependency
 * bump is not one. A vite config is code, so there it is every line, or none when it never mentions tests.
 */
function testSections(file, buf) {
  const all = buf ? buf.toString('utf8') : '';
  const vite = VITE.test(file) && VITE_TEST.test(all);
  let section = '';
  return all.split(/\r?\n/).map((l) => l.trim()).filter((line) => {
    if (VITE.test(file)) return vite;
    // [tool.pytest.ini_options], and not ["a"] on a line of its own inside a list.
    const header = line.match(/^\[\[?\s*([\w.:\- "']+?)\s*\]\]?\s*(#.*)?$/);
    if (header && !/^["'][^"']*["']$/.test(header[1])) section = header[1].replace(/["'\s]/g, '');
    if (!line || line.startsWith('#')) return false;
    if (section === 'tool') return /^["']?(pytest|tox)\b/.test(line);
    return /(^|[.:])(pytest|tox)([.:]|$)/.test(section) || (!section && /^tool\.["']?(pytest|tox)\b/.test(line));
  }).join('\n');
}

/**
 * The base's commands, and the scripts they reach in the package.json they run in: "npm test" there may
 * lead on to a script in another package.
 */
function commandsWithScripts(root, was, workdir, changes) {
  const cmds = [was.test, was.preTest, was.smoke];
  const file = path.posix.join((workdir || '').trim() || '.', 'package.json');
  const sha = changes.has(file) ? changes.get(file).oldSha : filesAt(root, 'HEAD', { only: file }).get(file);
  const top = sha && parse(readBlobs(root, [sha]).get(sha));
  const scripts = (top && top.scripts) || {};
  return [...cmds, ...[...reached(cmds, scripts)].map((name) => scripts[name])];
}

/**
 * Decide, before any of the pull request's code runs, whether there is anything to check, and read
 * all that will be needed. Null when there is not. Throws when git cannot be read.
 *
 * `before` and `after` are the config at the old commit and at this one. `isTest` comes from `before`.
 * The pull request's own idea of which files are tests is never asked: naming a source file there would
 * roll that file back too, and the old program with the old tests always passes.
 */
function planOldTests({ root, changes, config, before, after, isTest }) {
  const was = before.commands || {};
  const now = after.commands || {};
  const changed = (k) => Boolean(was[k]) && was[k] !== now[k];
  let commandChanged = ['test', 'preTest', 'smoke'].some(changed);

  const existing = [];
  const added = [];
  const manifests = [];
  const settings = [];
  const shared = [];
  for (const [file, c] of changes) {
    if (RUNNER_SETTINGS.test(file) || CONFTEST.test(file)) settings.push([file, c]);
    if (SHARED_SETTINGS.test(file)) shared.push([file, c]);
    else if (RUNNER_SETTINGS.test(file)) continue;
    else if (inTestTree(file, isTest)) {
      if (c.oldSha) existing.push([file, c]);
      else if (isTest(file)) added.push(file);
    } else if (path.posix.basename(file) === 'package.json' && isBlob(c.oldMode) && isBlob(c.newMode)) {
      manifests.push([file, c]);
    }
  }
  const odd = existing.find(([, c]) => !isBlob(c.oldMode));
  if (odd) throw new Error(`${shown(odd[0])} was not an ordinary file`);

  const blobs = readBlobs(root, [...existing, ...manifests, ...settings, ...shared]
    .flatMap(([, c]) => [isBlob(c.oldMode) && c.oldSha, isBlob(c.newMode) && c.newSha].filter(Boolean)));
  const same = (c) => isBlob(c.oldMode) && isBlob(c.newMode) && sameText(blobs.get(c.oldSha), blobs.get(c.newSha));
  const put = [];
  const edited = [];
  const gone = new Set();
  const text = (file, mode, sha) => testSections(file, isBlob(mode) && sha ? blobs.get(sha) : null);
  const unchecked = [
    ...settings.filter(([, c]) => !same(c)),
    ...shared.filter(([file, c]) => text(file, c.oldMode, c.oldSha) !== text(file, c.newMode, c.newSha)),
  ].map(([file]) => file);
  for (const [file, c] of existing) {
    if (same(c)) continue;
    edited.push(file);
    if (!c.newSha) gone.add(file);
    put.push({ file, data: blobs.get(c.oldSha), mode: c.oldMode === '100755' ? 0o755 : 0o644 });
  }
  const cmds = manifests.length ? commandsWithScripts(root, was, config.workdir, changes) : [];
  for (const [file, c] of manifests) {
    const old = parse(blobs.get(c.oldSha));
    const head = parse(blobs.get(c.newSha));
    if (!old || !head) continue;
    if (PACKAGE_SETTINGS.some((k) => JSON.stringify(old[k]) !== JSON.stringify(head[k]))) unchecked.push(file);
    if (JSON.stringify(old.scripts) === JSON.stringify(head.scripts)) continue;
    if (reachedScriptChanged(cmds, old.scripts, head.scripts)) commandChanged = true;
    put.push({ file, data: Buffer.from(`${JSON.stringify({ ...head, scripts: old.scripts }, null, 2)}\n`) });
  }
  // Not rolled back: old settings may not suit the new code. So say it was seen and not checked.
  const note = unchecked.length ? `this change edits test-runner settings (${nameSome(unchecked.map(shown))}), which Felix cannot check` : '';
  if (!edited.length && !commandChanged) return note ? { skip: note } : null;
  for (const file of added) put.push({ file, data: null });
  return {
    put, edited, gone, commandChanged, isTest, note,
    test: changed('test') ? was.test : (config.commands || {}).test,
    // Only one the base already had. One the pull request brings, or rewrites, could run nothing.
    testOne: was.testOne && was.testOne === now.testOne ? was.testOne : '',
    // Undefined: not changed, so whatever worked for the pull request.
    preTest: changed('preTest') ? was.preTest : undefined, smoke: changed('smoke') ? was.smoke : undefined,
  };
}

const renames = (files) => new Map((files || []).filter((f) => f.previous_filename && f.status === 'renamed').map((f) => [f.previous_filename, f.filename]));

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
  const setup = setupSteps(ctx, ctx);
  if (whole) {
    const own = await go([...setup, { cmd: ctx.test, timeoutMs: ctx.timeouts.testMs || 600000 }]);
    // Builds seldom clean up, so the built copy of a test this change deleted is still there and still
    // fails. That says nothing against the old tests, and must not hide a deleted one.
    return !own.ok && !own.outOfTime && !own.stuck && (ctx.smoke || '').trim() && plan.gone.size ? { ok: true } : own;
  }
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

/** An old test looks for a file where it used to be, so a move alone is enough to fail it. */
function movedNote(plan, files) {
  const n = [...renames(files).keys()].filter((f) => !PROSE.test(f) && !inTestTree(f, plan.isTest)).length;
  if (!n) return '';
  return ` This change also moves ${n} source file${n === 1 ? '' : 's'}, and a moved file can be the reason: the old tests still look for it in its old place.`;
}

/**
 * A pass claims only what happened. The command may do no more than compile, so "the old tests still
 * pass" would be a guess.
 */
function describe(plan, r, { whole, left }, changedFiles, proof = {}) {
  const n = plan.edited.length;
  const names = nameSome(plan.edited.map(shown));
  const files = n === 1 ? 'test file' : 'test files';
  if (r.ok) {
    const command = plan.commandChanged ? 'the old test commands' : whole ? 'the test command' : 'the one-file test command';
    const succeed = plan.commandChanged ? 'still succeed' : 'still succeeds';
    const { ran = [], unshown = [], grouped } = proof;
    const which = ran.length === n ? (n === 1 ? 'it was' : 'they were') : `${nameSome(ran.map(shown))} ${ran.length === 1 ? 'was' : 'were'}`;
    return n
      ? `${command} ${succeed} with the old version${n === 1 ? '' : 's'} of the ${n} ${files} this change edited put back (${names}), and Felix checked ${grouped ? 'them in groups, not one by one: at least one file in each group was' : `that ${which}`} run`
        + (unshown.length ? `; not shown to be used by the tests: ${nameSome(unshown.map(shown))}` : '')
      : `${command} ${succeed} with the new code`;
  }
  const note = whole ? '' : ` (${['one file at a time, as the whole suite is too slow to run twice', left.length && `left out ${left.join(', ')}`].filter(Boolean).join('; ')})`;
  const what = n
    ? `the old version${n === 1 ? '' : 's'} of ${n} changed ${files} fail${n === 1 ? 's' : ''} with the new code${plan.commandChanged ? ', run with the old test commands' : ''}`
    : 'the tests fail when run with the old test commands';
  return `${what} (${r.how})${note}. Right if the behaviour was meant to change; a warning sign if not.${movedNote(plan, changedFiles)}`
    + (n ? ` Files: ${names}` : '');
}

/** Break these one at a time, or in a few groups when there are many. Code never shares with data. */
function groupsOf(files) {
  const data = files.filter((f) => DATA.test(f));
  const code = files.filter((f) => !DATA.test(f));
  const deal = (list, n) => Array.from({ length: Math.min(n, list.length) }, (_, i, k = Math.min(n, list.length)) => list.filter((_f, at) => at % k === i));
  const first = deal(code, MAX_BREAKS - (data.length ? 1 : 0));
  return [...first, ...deal(data, MAX_BREAKS - first.length)];
}

/**
 * These commands just succeeded with the files as they are now. Do they read these files? Break them
 * and see that the same commands fail. Only that success makes the failure mean anything.
 *
 * Test code nobody notices settles it, so that ends it. Data nobody notices is only written down,
 * unless `strict`, when anything unnoticed ends it.
 * @returns {Promise<{ran:string[], unshown:string[], unrun?:string[], outOfTime?:boolean, stuck?:boolean}>}
 */
async function whatTheyRun(plan, work, setup, ctx, go, strict) {
  const files = (work.whole ? plan.edited : work.steps.map((s) => s.file)).filter((f) => !PROSE.test(f));
  const old = new Map(plan.put.map((p) => [p.file, p.data]));
  const groups = groupsOf(files);
  const found = { ran: [], unshown: [], grouped: groups.length < files.length };
  for (const group of groups) {
    const swap = createSwap(ctx.root);
    let r = null;
    try {
      for (const file of group) swap.put(file, breakFile(file, old.get(file)));
      r = await go([...setup, ...(work.whole ? work.steps : work.steps.filter((s) => group.includes(s.file)))], { keepGoing: true });
    } finally {
      if (!r || !r.stuck) swap.restore(); // the old test, not the pull request's own
    }
    if (r.stuck) return { ...found, stuck: true };
    if (r.outOfTime || r.timedOut) return { ...found, outOfTime: true };
    // One at a time, each broken file has a command of its own that has to fail.
    const unnoticed = work.whole || r.failed.some((s) => s.first) ? (r.ok ? group : []) : group.filter((f) => !r.failed.some((s) => s.file === f));
    found.ran.push(...group.filter((f) => !unnoticed.includes(f)));
    if (unnoticed.length && (strict || !DATA.test(unnoticed[0]))) return { ...found, unrun: unnoticed };
    found.unshown.push(...unnoticed);
  }
  // Data that is used says nothing about the test code, but with no code to ask about, it has to do.
  if (found.unshown.length && !found.ran.some((f) => !DATA.test(f))) return { ...found, unrun: found.unshown };
  return found;
}

/**
 * The old tests just succeeded, build and all. See that they were run, without building when the same
 * commands succeed that way first and then notice every broken file. Otherwise build for each break.
 */
async function proofFor(plan, work, setup, ctx, go) {
  const quick = setupSteps({ preTest: plan.preTest ?? ctx.preTest }, ctx);
  // Never when the base had other commands, to keep that case plain.
  if (quick.length < setup.length && !plan.commandChanged) {
    const unbroken = await go([...quick, ...work.steps]);
    if (unbroken.stuck || unbroken.outOfTime) return unbroken;
    const seen = unbroken.ok ? await whatTheyRun(plan, work, quick, ctx, go, true) : null;
    if (seen && !seen.unrun) return seen;
  }
  return whatTheyRun(plan, work, setup, ctx, go);
}

/**
 * Put the old tests in place, run them, and put everything back.
 *
 * @returns {Promise<{row:object|null, clean:boolean, built:boolean}>} `clean` is false when the folder
 *   is not as it was, or cannot safely be touched again. `built`: the build ran on other files than the
 *   pull request's own, so what it made is not theirs. No row when there is nothing to say.
 */
async function runOldTests(plan, ctx) {
  const work = stepsFor(plan, ctx);
  const say = (status, detail, output) => row(NAME, status, plan.note ? `${detail}${/[.!]$/.test(detail) ? ' Also, ' : '; also, '}${plan.note}` : detail, output);
  if (!work.steps.length) return { row: say('skip', [TOO_SLOW, work.left.length && `left out ${work.left.join(', ')}`].filter(Boolean).join('; ')), clean: true, built: false };
  logger.step('T1', `${NAME}: ${plan.edited.length} edited test file(s)${plan.commandChanged ? ', and the test command changed' : ''}`);

  // One limit on everything below, so a slow suite cannot be made to run for ever.
  const end = Date.now() + Math.min(MAX_TOTAL_MS, 3 * (ctx.timeouts.testMs || MAX_TOTAL_MS));
  const go = (steps, opts) => runSteps(steps, { ...ctx, ...opts, limitMs: end - Date.now() });
  // The base's own setup step and build when this change edited them, or else the ones that worked here.
  const smoke = plan.smoke ?? ctx.smoke;
  const setup = setupSteps({ preTest: plan.preTest ?? ctx.preTest, smoke }, ctx);
  const built = Boolean((smoke || '').trim());
  // Builds seldom clean up, so a built copy of a test this change deleted may stay behind, where it
  // would notice bugs that the change's own tests do not.
  const leftover = Boolean(setup.length && plan.gone.size);
  const swap = createSwap(ctx.root);
  const done = { ran: null, proof: {}, again: null, problem: null };
  try {
    // Removals first: on a disk that ignores case, a file renamed only by case is the same file.
    for (const p of [...plan.put].sort((a, b) => (a.data ? 1 : 0) - (b.data ? 1 : 0))) swap.put(p.file, p.data, p.mode);
    done.ran = await go([...setup, ...work.steps], { keepGoing: true, nameFailures: true });
    if (done.ran.ok && !work.left.length && !plan.note && plan.edited.length) done.proof = await proofFor(plan, work, setup, ctx, go);
  } catch (e) {
    logger.warn(`${NAME}: ${e.message}`);
    done.problem = e;
    done.ran = null;
  }
  // A container that outlived its time limit could swap a folder for a link while Felix writes, so
  // the files stay as they are. The whole folder is thrown away at the end of the run anyway.
  done.stuck = Boolean(done.ran && (done.ran.stuck || done.proof.stuck));
  if (done.stuck) return { row: rowFor(plan, work, ctx, done, say), clean: false, built, leftover };
  try { swap.restore(); } catch (e) {
    logger.warn(`${NAME}: ${e.message}`);
    const said = rowFor(plan, work, ctx, done, say) || say('skip', 'no answer');
    return { row: { ...said, detail: `${said.detail}. ${NOT_BACK}` }, clean: false, built, leftover };
  }
  // Only with every file back: otherwise it would not be the pull request's own tests that ran.
  if (done.ran && !done.ran.ok && !done.ran.outOfTime) done.again = await ownTestsAgain(plan, { whole: work.whole, failed: done.ran.failed }, ctx, go);
  return { row: rowFor(plan, work, ctx, done, say), clean: !(done.again && done.again.stuck), built, leftover };
}

/** What happened, in words. */
function rowFor(plan, work, ctx, { ran, proof, again, problem, stuck }, say) {
  // Which answers changed is what a person needs to decide. For the comment: the judge never sees it.
  const warn = (detail) => ({ ...say('fail', detail, ran.output), ...(ran.failures ? { failures: ran.failures } : {}) });
  if (!ran) {
    return say('skip', problem instanceof SwapError
      ? 'did not run: could not put the old tests in place safely'
      : 'did not run: Felix hit a problem running them');
  }
  if (stuck && (ran.ok || ran.outOfTime)) return say('skip', OUT_OF_TIME);
  if (stuck) return warn(`${describe(plan, ran, work, ctx.files)}. It ran under docker and may still be running, so nothing more was done in this folder`);
  if (ran.outOfTime) return say('skip', OUT_OF_TIME);
  if (ran.ok) {
    if (work.left.length) return say('skip', `no answer: the edited test files that were run succeed in their old form, but not all could be run (left out ${work.left.join(', ')})`);
    if (plan.note) return row(NAME, 'skip', `no answer: the old tests succeed, but ${plan.note}`);
    if (!plan.edited.length) return { ...say('pass', describe(plan, ran, work, ctx.files), ran.output), commandOnly: true };
    if (proof.outOfTime) return say('skip', OUT_OF_TIME);
    if (proof.unrun) return say('skip', `no answer: the test command does not run ${nameSome(proof.unrun.map(shown))}, or runs a prebuilt copy`);
    // Only documents and pictures were edited. Nothing went wrong and nothing was shown, so say nothing.
    if (!proof.ran.length) return null;
    return say('pass', describe(plan, ran, work, ctx.files, proof), ran.output);
  }
  if (!again || again.ok) return warn(describe(plan, ran, work, ctx.files));
  return say('skip', again.outOfTime ? OUT_OF_TIME : NOT_TWICE);
}

module.exports = { configAt, planOldTests, runOldTests, NAME };
