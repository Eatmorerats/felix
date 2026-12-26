/**
 * after-tests.js — the two checks that run the tests AGAIN with something changed, joined up for
 * tier1.js: "old tests" (old-tests.js) and "planted bugs" (planted-bugs.js).
 *
 * Both are advice for a person and can never change a verdict. Every row is hard:false and none is
 * `required`, anything that goes wrong in here becomes a "did not run" row rather than a crash, and
 * prompt.js never shows either row to the AI judge, whatever it says.
 */

const path = require('path');
const { resolveOldTests, resolvePlantedBugs } = require('./config');
const { FAST_MS, changesBetween, filesAt, testMatcher, row } = require('./rerun');
const oldTests = require('./old-tests');
const plantedBugs = require('./planted-bugs');
const { LABELS, createClock } = require('./timing');
const { logger } = require('./util/logger');

/**
 * Call BEFORE any of the pull request's code runs: all the reading of git happens here.
 *
 * @param {string} [o.oldSha]  the commit whose tests count as the old ones. Without it, nothing runs.
 * @returns {{old:object|null, planted:object|null}} each a plan, `{ skip }` with the reason, or null
 */
function planReruns({ root, oldSha, headSha, config, files }) {
  const none = { old: null, planted: null };
  const wantOld = resolveOldTests(config.oldTests).enabled;
  const wantPlanted = resolvePlantedBugs(config.plantedBugs).enabled;
  if (!oldSha || (!wantOld && !wantPlanted)) return none;

  const attempt = (fn) => {
    try { return fn(); } catch (e) {
      logger.warn(`could not read the old commit: ${e.message}`);
      return { skip: 'did not run: could not read what this change edited from git' };
    }
  };
  // Which files are tests is the BASE branch's answer. The pull request's own is never used.
  const read = attempt(() => {
    const before = oldTests.configAt(root, oldSha);
    const after = oldTests.configAt(root, 'HEAD');
    return { before, after, changes: changesBetween(root, oldSha), isTest: testMatcher(before.test && before.test.filePattern) };
  });
  const plan = (want, fn) => {
    if (!want) return null;
    return read.skip ? read : attempt(fn);
  };
  const planted = plan(wantPlanted, () => {
    const made = plantedBugs.planPlantedBugs({ root, headSha, files: files || [], config, ...read });
    return made && { ...made, leftover: builtCopyKept(root, read) };
  });
  return {
    old: plan(wantOld, () => oldTests.planOldTests({ root, config, ...read })),
    planted,
  };
}

const LEFTOVER_TEST = 'did not run: this change deletes or renames a test file, and a built copy of the old one may still be there to notice bugs that the tests it leaves do not';

/**
 * Is there a file in the repo that could be the built copy of a test this change deletes? Some projects
 * commit what they build. It goes by name alone, whatever the folder and the ending.
 */
function builtCopyKept(root, { changes, isTest }) {
  const bare = (file) => path.posix.parse(file).name;
  const gone = new Set([...changes].filter(([file, c]) => c.oldSha && !c.newSha && isTest(file)).map(([file]) => bare(file)));
  return gone.size > 0 && [...filesAt(root, 'HEAD', { all: true }).keys()].some((file) => gone.has(bare(file)));
}

/** Run whichever checks have a plan, old tests first. Only call this when the tests passed. */
async function runReruns(plans, { config, testMs, fastMs = FAST_MS, earlier = [], clock = createClock(), ...rest }) {
  const c = config.commands || {};
  const passed = (name) => earlier.some((r) => r.name === name && r.status === 'pass');
  const ctx = {
    ...rest, testMs, fast: testMs <= fastMs, timeouts: config.timeouts || {},
    workdir: config.workdir, test: c.test, testOne: c.testOne,
    // The tests passed even if one of these failed, so a failed one is not something they need.
    preTest: passed('preTest') ? c.preTest : '', smoke: passed('build/smoke') ? c.smoke : '',
    smokeMs: config.smoke && config.smoke.timeoutMs,
  };
  const rows = [];
  let clean = true;
  let leftover = false;
  // Stopping `docker run` may leave the container going, still able to write to the sandbox while
  // Felix changes files there from the host. So nothing is changed after a step that timed out, and
  // planted bugs, which make time-outs likely, are not planted under docker at all.
  const docker = rest.isolation.mode === 'docker';
  const timedOut = docker && earlier.some((r) => r.timedOut);
  for (const [plan, name, start, label] of [
    [plans.old, oldTests.NAME, oldTests.runOldTests, LABELS.oldTests],
    [plans.planted, plantedBugs.NAME, plantedBugs.runPlantedBugs, LABELS.plantedBugs],
  ]) {
    if (!plan) continue;
    if (plan.skip) { rows.push(row(name, 'skip', plan.skip)); continue; }
    if (timedOut) {
      rows.push(row(name, 'skip', 'did not run: an earlier step timed out under docker and may still be running, so it is not safe to change files'));
      continue;
    }
    if (docker && start === plantedBugs.runPlantedBugs) {
      rows.push(row(name, 'skip', 'did not run: Felix does not plant bugs under docker isolation, where a test that never ends could still be running while files are changed'));
      continue;
    }
    // Files left behind by the check before would be tested as if the pull request wrote them.
    if (!clean) { rows.push(row(name, 'skip', 'did not run: the last check could not put the folder back as it was')); continue; }
    if (leftover || plan.leftover) { rows.push(row(name, 'skip', LEFTOVER_TEST)); continue; }
    try {
      const done = await clock.time(label, () => start(plan, ctx));
      clean = done.clean;
      leftover = Boolean(done.leftover);
      ctx.built = Boolean(done.built); // the built folder no longer holds the pull request's own files
      if (done.row) rows.push(done.row);
    } catch (e) {
      logger.warn(`${name}: ${e.message}`);
      rows.push(row(name, 'skip', 'did not run: Felix hit a problem running it'));
    }
  }
  return rows;
}

module.exports = { planReruns, runReruns };
