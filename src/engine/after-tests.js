/**
 * after-tests.js — the two checks that run the tests AGAIN with something changed, joined up for
 * tier1.js: "old tests" (old-tests.js) and "planted bugs" (planted-bugs.js).
 *
 * Both are advisory by construction. Every row is hard:false and none is `required`, and anything
 * that goes wrong in here becomes a "did not run" row rather than a crash, so neither can change a
 * verdict in either direction.
 */

const { resolveOldTests, resolvePlantedBugs } = require('./config');
const { FAST_MS, changesBetween, row } = require('./rerun');
const oldTests = require('./old-tests');
const plantedBugs = require('./planted-bugs');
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
  const changes = attempt(() => changesBetween(root, oldSha));
  const plan = (want, fn) => {
    if (!want) return null;
    return changes.skip ? changes : attempt(fn);
  };
  return {
    old: plan(wantOld, () => oldTests.planOldTests({ root, oldSha, changes, config })),
    planted: plan(wantPlanted, () => plantedBugs.planPlantedBugs({ root, headSha, changes, files: files || [], config })),
  };
}

/** Run whichever checks have a plan, old tests first. Only call this when the tests passed. */
async function runReruns(plans, { config, testMs, fastMs = FAST_MS, ...rest }) {
  const c = config.commands || {};
  const ctx = {
    ...rest, testMs, fast: testMs <= fastMs, timeouts: config.timeouts || {},
    workdir: config.workdir, test: c.test, testOne: c.testOne,
  };
  const rows = [];
  let clean = true;
  for (const [plan, name, start] of [
    [plans.old, oldTests.NAME, oldTests.runOldTests],
    [plans.planted, plantedBugs.NAME, plantedBugs.runPlantedBugs],
  ]) {
    if (!plan) continue;
    if (plan.skip) { rows.push(row(name, 'skip', plan.skip)); continue; }
    // Files left behind by the check before would be tested as if the pull request wrote them.
    if (!clean) { rows.push(row(name, 'skip', 'did not run: files the last check changed could not be put back')); continue; }
    try {
      const done = await start(plan, ctx);
      clean = done.clean;
      rows.push(done.row);
    } catch (e) {
      logger.warn(`${name}: ${e.message}`);
      rows.push(row(name, 'skip', 'did not run: Felix hit a problem running it'));
    }
  }
  return rows;
}

module.exports = { planReruns, runReruns };
