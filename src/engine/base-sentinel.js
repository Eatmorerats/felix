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
// `external_id` when a run tested nothing. A marker rather than '', so it always overwrites an
// earlier SHA.
const NOT_TESTED = 'not-tested';
const SHA = /^[0-9a-f]{40,64}$/;

const short = (sha) => String(sha || '').slice(0, 7);
const foot = `\n\n<sub>Felix v${version} · base freshness check</sub>`;

/** What "Felix base" says for each way a verify run can end. */
function describe({ outcome, baseRef, testedBaseSha, movedTo, reason }) {
  const at = testedBaseSha ? ` @${short(testedBaseSha)}` : '';
  const named = `\`${baseRef}\``;
  switch (outcome) {
    // No conclusion: published as in_progress, so the sentinel can see the SHA before any pass.
    case 'checking':
      return {
        conclusion: null,
        title: `Checking against ${baseRef}${at}`,
        summary: `## Felix — base ⏳ **CHECKING**\n\nFelix tested this PR merged with ${named} and is confirming it has not moved.`,
      };
    case 'tested':
      return {
        conclusion: 'success',
        title: `Tested against ${baseRef}${at}`,
        summary: `## Felix — base ✅ **TESTED**\n\nFelix tested this PR merged with ${named} at \`${testedBaseSha}\`.`,
      };
    case 'moved':
      return {
        conclusion: 'failure',
        title: `Out of date: ${baseRef} moved to ${short(movedTo)} while Felix was testing`,
        summary: `## Felix — base ❌ **OUT OF DATE**\n\nFelix tested this PR against ${named} at \`${testedBaseSha}\`, `
          + `and it is now at \`${movedTo}\`. **Re-run Felix before merging.**`,
      };
    case 'conflict':
      return {
        conclusion: 'failure',
        title: `Conflicts with ${baseRef}${at}`,
        summary: `## Felix — base ❌ **CONFLICT**\n\nThis PR does not merge cleanly with ${named}, so Felix ran none `
          + `of its code. Merge ${named} into the PR, resolve the conflicts, and push.`,
      };
    case 'unavailable':
      return {
        conclusion: 'failure',
        title: `Could not reach ${baseRef}${at}`,
        summary: `## Felix — base ❌ **COULD NOT REACH**\n\nFelix could not confirm this PR against the current ${named}. `
          + 'Re-run Felix before merging.',
      };
    case 'skipped':
    case 'refused': {
      // A refusal is Felix declining to grade, so it must not read as passing the way a skip does.
      const refused = outcome === 'refused';
      return {
        conclusion: refused ? 'failure' : 'neutral',
        title: `Not tested: ${reason} (${baseRef}${at})`,
        summary: `## Felix — base ${refused ? '❌' : '⏭️'} **NOT TESTED**\n\nFelix did not run this PR's code: ${reason}.`,
      };
    }
    default:
      throw new Error(`unknown "${CHECK_NAME}" outcome: ${outcome}`);
  }
}

/**
 * The verify run's half. Best-effort, behind the same guards as the verdict check, unless
 * `mustPublish`: then a failed write throws, for the writes that settle a pending or passing check.
 *
 * `external_id` is the SHA the sentinel compares against. A run that tested nothing marks it
 * `not-tested`, because it has nothing to go out of date.
 */
async function publishBaseCheck({ gh, owner, repo, headSha, post, dryRun, env, mustPublish = false, ...what }) {
  if (!post || dryRun || env.FELIX_CHECK_RUN === 'false' || !headSha) return false;
  try {
    const { conclusion, title, summary } = describe(what);
    const written = await gh.createCheckRun(owner, repo, {
      headSha,
      name: CHECK_NAME,
      conclusion,
      title,
      summary: summary + foot,
      externalId: (!['skipped', 'refused'].includes(what.outcome) && what.testedBaseSha) || NOT_TESTED,
    });
    // The client answers a 404 with null rather than throwing.
    if (written === null) throw new Error('GitHub did not accept the check run.');
    return true;
  } catch (e) {
    if (mustPublish) {
      throw new Error(`could not write the ${CHECK_NAME} result, so the check may be left pending or out of date: ${e.message}`);
    }
    logger.warn(`could not publish the ${CHECK_NAME} check run: ${e.message}`);
    return false;
  }
}

/** The pushed branch, or null for anything that is not a branch update. */
function readPush(env) {
  const ref = String(env.GITHUB_REF || '');
  if (!ref.startsWith('refs/heads/')) return null;
  const event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  // A deleted branch arrives as an all-zero SHA.
  if (event.deleted || /^0+$/.test(String(event.after))) return null;
  return { branch: ref.slice('refs/heads/'.length) };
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
  const { branch } = push;
  const gh = createGitHub(env.GITHUB_TOKEN, opts.apiBase ? { apiBase: opts.apiBase } : {});
  // The tip as it is NOW, not the event's: re-running an old push job must not fail PRs that
  // were tested against something newer.
  const tip = await gh.getBranchSha(owner, repo, branch);
  if (!tip) throw new Error(`Could not read the tip of ${branch} (not found, or no access).`);
  const prs = await gh.listOpenPRs(owner, repo, branch);

  const stale = [];
  const errors = [];
  for (const pr of prs) {
    // One PR failing must not leave the rest unchecked.
    try {
      const run = await gh.getCheckRun(owner, repo, pr.head.sha, CHECK_NAME);
      // No check, or no tested SHA on it, means there is nothing to expire.
      if (!run || !SHA.test(run.external_id) || run.external_id === tip) continue;
      if (!post || dryRun) {
        stale.push(pr.number);
        logger.info(`dry-run — not publishing. #${pr.number} is out of date`);
        continue;
      }
      // A verify run may have written since the read above. The Checks API has no
      // compare-and-swap, so reading again narrows that window but cannot close it. It fails
      // safe: the write below carries the OLD SHA with a failure, so a lost race shows
      // "Out of date" (re-running Felix fixes it) and never a green for an old base.
      const latest = await gh.getCheckRun(owner, repo, pr.head.sha, CHECK_NAME);
      if (latest && latest.external_id === tip) continue;
      stale.push(pr.number);
      const written = await gh.createCheckRun(owner, repo, {
        externalId: run.external_id,
        headSha: pr.head.sha,
        name: CHECK_NAME,
        conclusion: 'failure',
        title: `Out of date: ${branch} moved to ${short(tip)} since Felix tested this`,
        summary: `## Felix — base ❌ **OUT OF DATE**\n\n\`${branch}\` is now at \`${tip}\`, which is not what `
          + 'Felix tested this PR against. **Re-run Felix before merging.**' + foot,
      });
      // A 404 comes back as null, not a throw, and this PR is then still showing green.
      if (written === null) throw new Error('GitHub did not accept the check run.');
    } catch (e) {
      errors.push(`#${pr.number}: ${e.message}`);
      logger.warn(`could not check #${pr.number}: ${e.message}`);
    }
  }
  logger.info(`base sentinel: ${branch} @${short(tip)} — ${prs.length} open PR(s), ${stale.length} out of date`);
  return { branch, tip, open: prs.length, stale, errors };
}

module.exports = { runBaseSentinel, publishBaseCheck, readPush, CHECK_NAME };
