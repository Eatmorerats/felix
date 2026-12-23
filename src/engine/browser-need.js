/**
 * browser-need.js — does this PR's repo ask for a real browser?
 *
 * The Action installs Chromium only when the answer is yes, so a repo that never turned on page
 * loads or flows pays nothing. The answer is read from the BASE ref's felix.config.json over the
 * API and never from the checkout: the checkout is the PR's code, and letting it decide would let
 * a PR switch the install step on (or off) for itself. This runs before Felix runs any PR code,
 * with only GITHUB_TOKEN in its environment.
 */

const { createGitHub, parseTarget } = require('./github');
const { baseConfigFetcher } = require('./index');
const { parseConfigJSON, resolvePolicy } = require('./config');
const { wantsBrowser } = require('./drive');

/**
 * @param {object} opts
 * @param {string} opts.target  "owner/repo#123"
 * @param {object} [opts.env]   environment (default process.env)
 * @param {object} [opts.gh]    GitHub client (injectable for tests)
 * @returns {Promise<{needed: boolean, reason: string}>}
 */
async function resolveBrowserNeed({ target, env = process.env, gh } = {}) {
  const { owner, repo, number } = parseTarget(target);
  const client = gh || createGitHub(env.GITHUB_TOKEN, env.FELIX_API_BASE ? { apiBase: env.FELIX_API_BASE } : {});

  const pr = await client.getPR(owner, repo, number);
  if (!pr) throw new Error(`PR ${owner}/${repo}#${number} not found (or no access).`);

  // Drafts are deferred by Felix before anything runs, so there is nothing to drive.
  if (pr.draft) return { needed: false, reason: 'this pull request is a draft, so Felix will not run it yet' };

  const base = await baseConfigFetcher(client, owner, repo, { baseSha: pr.base.sha, baseRef: pr.base.ref })();
  if (!base || !base.present) return { needed: false, reason: 'there is no felix.config.json on the base branch' };

  const policy = resolvePolicy(parseConfigJSON(base.raw, 'the base ref'));
  return wantsBrowser(policy)
    ? { needed: true, reason: 'the base branch turns on page loads or click-throughs, which need a real browser' }
    : { needed: false, reason: 'the base branch does not turn on page loads or click-throughs' };
}

module.exports = { resolveBrowserNeed };
