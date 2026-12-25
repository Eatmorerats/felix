/**
 * base-sentinel.js — the "Felix base" check, and the `push` half that expires it.
 *
 * WHY. A verify run tests the PR merged with the base branch as it was at that moment. When
 * another PR merges afterwards, the green on this one describes a combination that no longer
 * exists, and nothing on the PR says so: no event fires on it.
 *
 * So each verify run records the base SHA it tested in the check run's `external_id`, and on a
 * push to a base branch this compares that SHA with the new tip for every open PR into it. It
 * reads over the API only. It does not check out PR code, install anything or call the judge,
 * which is what makes it cheap enough to run on every merge.
 *
 * IT PUBLISHES ITS OWN CHECK RUN, deliberately not "Felix verdict" — check runs upsert by
 * (SHA, name), so sharing the name would overwrite a real verdict with a judgment this did not
 * make. Same reasoning as sentinel.js. A repo that gates on Felix must mark BOTH Required.
 */

const fs = require('fs');
const { version } = require('../../package.json');
const { logger } = require('./util/logger');
const { createGitHub } = require('./github');

const CHECK_NAME = 'Felix base';

const short = (sha) => String(sha || '').slice(0, 7);
const foot = `\n\n<sub>Felix v${version} · base freshness check</sub>`;

/**
 * The verify run's half: say what was tested, or that it conflicts. Best-effort, behind the same
 * guards as the verdict check.
 */
async function publishBaseCheck({ gh, owner, repo, headSha, baseRef, testedBaseSha, conflict = false, post, dryRun, env }) {
  if (!post || dryRun || env.FELIX_CHECK_RUN === 'false' || !headSha) return false;
  try {
    await gh.createCheckRun(owner, repo, {
      headSha,
      name: CHECK_NAME,
      conclusion: conflict ? 'failure' : 'success',
      title: conflict ? `Conflicts with ${baseRef}` : `Tested against ${baseRef} @${short(testedBaseSha)}`,
      summary: (conflict
        ? `## Felix — base ❌ **CONFLICT**\n\nThis PR does not merge cleanly with \`${baseRef}\`, so Felix ran none `
          + `of its code. Merge \`${baseRef}\` into the PR, resolve the conflicts, and push.`
        : `## Felix — base ✅ **TESTED**\n\nFelix tested this PR merged with \`${baseRef}\` at \`${testedBaseSha}\`.`)
        + foot,
      externalId: testedBaseSha,
    });
    return true;
  } catch (e) {
    logger.warn(`could not publish the ${CHECK_NAME} check run: ${e.message}`);
    return false;
  }
}

/** The pushed branch and its new tip, or null for anything that is not a branch update. */
function readPush(env) {
  const ref = String(env.GITHUB_REF || '');
  if (!ref.startsWith('refs/heads/')) return null;
  const event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  // A deleted branch arrives as an all-zero SHA.
  if (event.deleted || /^0+$/.test(String(event.after))) return null;
  if (!/^[0-9a-f]{40,64}$/.test(String(event.after))) {
    throw new Error('The event payload has no usable "after" SHA. base-sentinel must run on a push event.');
  }
  return { branch: ref.slice('refs/heads/'.length), tip: event.after };
}

/**
 * Mark "Felix base" failed on every open PR whose tested base is no longer the tip.
 *
 * @param {object} opts  { repo: "owner/name", env, dryRun, post, apiBase }
 * @returns {{branch, tip, open:number, stale:number[], errors:string[]}}
 */
async function runBaseSentinel(opts) {
  const env = opts.env || process.env;
  const dryRun = opts.dryRun !== undefined ? opts.dryRun : env.FELIX_DRY_RUN !== 'false';
  const post = opts.post !== undefined ? opts.post : env.FELIX_POST_COMMENT === 'true';

  const [owner, repo] = String(opts.repo || '').split('/');
  if (!owner || !repo) throw new Error(`Expected owner/repo, got "${opts.repo}".`);

  const push = readPush(env);
  if (!push) {
    logger.info('not a branch update — nothing to check');
    return { branch: null, tip: null, open: 0, stale: [], errors: [] };
  }
  const { branch, tip } = push;
  const gh = createGitHub(env.GITHUB_TOKEN, opts.apiBase ? { apiBase: opts.apiBase } : {});
  const prs = await gh.listOpenPRs(owner, repo, branch);

  const stale = [];
  const errors = [];
  for (const pr of prs) {
    // One PR failing must not leave the rest unchecked.
    try {
      const run = await gh.getCheckRun(owner, repo, pr.head.sha, CHECK_NAME);
      // No check means Felix never tested it, so there is nothing to expire.
      if (!run || run.external_id === tip) continue;
      stale.push(pr.number);
      if (!post || dryRun) {
        logger.info(`dry-run — not publishing. #${pr.number} is out of date`);
        continue;
      }
      // No externalId: the stored one stays the SHA Felix really tested.
      await gh.createCheckRun(owner, repo, {
        headSha: pr.head.sha,
        name: CHECK_NAME,
        conclusion: 'failure',
        title: `Out of date: ${branch} moved to ${short(tip)} since Felix tested this`,
        summary: `## Felix — base ❌ **OUT OF DATE**\n\n\`${branch}\` is now at \`${tip}\`, which is not what `
          + 'Felix tested this PR against. **Re-run Felix before merging.**' + foot,
      });
    } catch (e) {
      errors.push(`#${pr.number}: ${e.message}`);
      logger.warn(`could not check #${pr.number}: ${e.message}`);
    }
  }
  logger.info(`base sentinel: ${branch} @${short(tip)} — ${prs.length} open PR(s), ${stale.length} out of date`);
  return { branch, tip, open: prs.length, stale, errors };
}

module.exports = { runBaseSentinel, publishBaseCheck, readPush, CHECK_NAME };
