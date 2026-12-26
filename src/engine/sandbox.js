/**
 * sandbox.js — check out the PR head, merged with its base branch, into a disposable git worktree.
 *
 * Felix exercises the *actual PR code*, so it needs that commit on disk. We use
 * `git worktree` against the target repo clone: fast, shares the object store,
 * and tears down cleanly. The worktree dir lives under .felix-worktrees/ (which
 * .gitignore already excludes) and gets a clean, secret-free environment.
 */

const fs = require('fs');
const path = require('path');
const { run } = require('./util/exec');
const { buildCleanEnv } = require('./util/env');
const { logger } = require('./util/logger');

/**
 * @param {object} opts
 * @param {string} opts.repoPath   git clone of the *base* repo
 * @param {string} opts.headSha    commit SHA of the PR head
 * @param {number} opts.prNumber   PR number (used to fetch refs/pull/N/head)
 * @param {string} opts.baseRef    base branch name, for messages
 * @param {string} opts.baseSha    that branch's tip at run time (from the API), merged into the head
 * @param {string} [opts.token]    used only to fetch baseSha when the clone does not hold it
 * @param {string} [opts.rootDir]  where to place worktrees (default: repoPath/.felix-worktrees)
 * @param {object} [opts.deps]     test seam: { run } — so the env handed to `git worktree add`
 *                                 is assertable at the CALL SITE, not just in buildCleanEnv
 * @returns {{dir, cleanEnv, teardown, baseRef:string, testedBaseSha:string, baseAhead:boolean}}
 * @throws with `baseProblem` set ('base_conflict' | 'base_unavailable') when the merged tree
 *         cannot be built. No worktree is left behind, so no PR code can run.
 */
async function createSandbox({ repoPath, headSha, prNumber, baseRef, baseSha, token, rootDir, deps = {} }) {
  const runFn = deps.run || run;
  if (!fs.existsSync(path.join(repoPath, '.git'))) {
    throw new Error(`${repoPath} is not a git repository (no .git).`);
  }
  const base = rootDir || path.join(repoPath, '.felix-worktrees');
  fs.mkdirSync(base, { recursive: true });
  const dir = path.join(base, `pr-${prNumber}-${headSha.slice(0, 8)}`);

  // Minimal, secret-free environment. Used for BOTH halves of this function: the untrusted
  // scripts the caller will run, and the local git commands below.
  const cleanEnv = buildCleanEnv();

  // Make sure the head commit is present locally. In CI the PR ref is usually
  // already fetched; otherwise pull it explicitly. Best-effort — a missing
  // remote ref just means we rely on the SHA already being in the object store.
  //
  // These two keep the PARENT environment on purpose. They are the only git calls here that
  // touch the network, and authentication rides in the environment on some setups (GIT_ASKPASS,
  // a credential helper's own vars). Stripping it would turn a working private-repo fetch into
  // a silent "|| true" no-op, and Felix would then judge whatever stale SHA it already had.
  // Fetch still fires `reference-transaction`, so hooksPath is pointed at nothing. `env` is
  // written out rather than left to util/exec's default so the exception is visible as a
  // choice — an unmarked missing `env` is exactly the bug this change is fixing.
  await runFn(`git -c core.hooksPath=/dev/null fetch --quiet origin "+refs/pull/${prNumber}/head:refs/felix/pr-${prNumber}" || true`, {
    cwd: repoPath, env: process.env, timeoutMs: 120000,
  });
  await runFn(`git -c core.hooksPath=/dev/null fetch --quiet origin ${headSha} || true`, { cwd: repoPath, env: process.env, timeoutMs: 120000 });

  // The base branch AS IT IS NOW, not pr.base.sha: PRs merged since this one was opened are
  // exactly what testing the head alone misses. A failure here is never a fallback to head-only,
  // because that would report on a combination nobody built.
  const testedBaseSha = String(baseSha || '');
  if (!/^[0-9a-f]{40,64}$/.test(testedBaseSha)) {
    throw baseError('base_unavailable', `Felix could not read the tip of the base branch "${baseRef}" from the GitHub API.`);
  }
  // A checkout with fetch-depth: 0 normally holds the commit already, and then no network is
  // needed. That matters because `persist-credentials: false` leaves the clone unable to fetch
  // from a private repo on its own.
  const haveBase = () => runFn(`git cat-file -e "${testedBaseSha}^{commit}"`, { cwd: repoPath, env: cleanEnv, timeoutMs: 60000 });
  if ((await haveBase()).code !== 0) {
    const fetched = await runFn(`git -c core.hooksPath=/dev/null fetch --quiet --no-tags origin ${testedBaseSha}`, {
      cwd: repoPath, env: authEnv(token), timeoutMs: 120000,
    });
    if (fetched.code !== 0 || (await haveBase()).code !== 0) {
      // This text reaches the PR comment, so the credential is scrubbed even though git does
      // not normally print it.
      // Scrubbed BEFORE the cut, which could otherwise leave half a secret that no longer matches.
      let said = String(fetched.combined || '');
      for (const secret of [token, token && basic(token)]) {
        if (secret) said = said.split(secret).join('***');
      }
      throw baseError('base_unavailable', `Felix could not fetch the base branch "${baseRef}": ${said.slice(-500)}`, testedBaseSha);
    }
  }

  // Remove a stale worktree at the same path, then add fresh. BOTH get the clean env: `add`
  // runs the repo's post-checkout hook (see util/env.js), and neither needs credentials.
  await runFn(`git worktree remove --force "${dir}" || true`, { cwd: repoPath, env: cleanEnv, timeoutMs: 60000 });
  const add = await runFn(`git worktree add --detach --force "${dir}" ${headSha}`, {
    cwd: repoPath, env: cleanEnv, timeoutMs: 120000,
  });
  if (add.code !== 0) {
    throw new Error(`git worktree add failed: ${add.combined.slice(-500)}`);
  }
  logger.debug(`sandbox at ${dir}`);

  const teardown = async () => {
    try {
      await runFn(`git worktree remove --force "${dir}"`, { cwd: repoPath, env: cleanEnv, timeoutMs: 60000 });
    } catch (e) {
      logger.warn(`sandbox teardown: ${e.message}`);
    }
  };

  // Merge the base tip into the head. Same clean env as `worktree add`, for the same reason
  // (hooks), and hooksPath points at nothing so none runs at all. It is /dev/null rather than an
  // empty folder because any folder near the worktree is one the PR could ship hooks in. The
  // identity is fixed (a runner has none), and signing is off so a global setting cannot fail it.
  const merge = await runFn(
    'git -c core.hooksPath=/dev/null -c user.name=Felix -c user.email=felix@invalid -c commit.gpgsign=false '
    + `merge --ff --no-edit ${testedBaseSha}`,
    { cwd: dir, env: cleanEnv, timeoutMs: 120000 }
  );
  if (merge.code !== 0) {
    // Unmerged paths are what tell a real conflict from git failing for some other reason
    // (most often a shallow clone, which has no common ancestor to merge from).
    const unmerged = await runFn('git diff --name-only --diff-filter=U', { cwd: dir, env: cleanEnv, timeoutMs: 60000 });
    const conflicts = String(unmerged.stdout || '').trim().split('\n').filter(Boolean);
    await runFn('git -c core.hooksPath=/dev/null merge --abort', { cwd: dir, env: cleanEnv, timeoutMs: 60000 });
    await teardown();
    if (conflicts.length) {
      throw baseError('base_conflict',
        `This PR conflicts with its base branch "${baseRef}" (${conflicts.length} file(s)). `
        + `Merge "${baseRef}" into the PR, resolve the conflicts, and push.`,
        testedBaseSha);
    }
    throw baseError('base_unavailable',
      `Felix could not merge the base branch "${baseRef}" into this PR. Check that the workflow checks out `
      + `with fetch-depth: 0. git said: ${String(merge.combined || '').slice(-500)}`,
      testedBaseSha);
  }
  // HEAD only moves when the base held commits the head did not.
  const after = await runFn('git rev-parse HEAD', { cwd: dir, env: cleanEnv, timeoutMs: 60000 });
  const baseAhead = String(after.stdout || '').trim() !== headSha;

  return { dir, cleanEnv, teardown, baseRef, testedBaseSha, baseAhead };
}

const basic = (token) => Buffer.from(`x-access-token:${token}`).toString('base64');

/**
 * The parent env plus the token, for ONE fetch. It travels as environment config, so it is
 * never written to .git/config and never appears on a command line. The empty value first
 * clears any header a checkout already stored; GitHub rejects a request carrying two.
 */
function authEnv(token) {
  if (!token) return process.env;
  const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const key = 'http.https://github.com/.extraheader';
  return {
    ...process.env,
    GIT_CONFIG_COUNT: String(n + 2),
    [`GIT_CONFIG_KEY_${n}`]: key,
    [`GIT_CONFIG_VALUE_${n}`]: '',
    [`GIT_CONFIG_KEY_${n + 1}`]: key,
    [`GIT_CONFIG_VALUE_${n + 1}`]: `AUTHORIZATION: basic ${basic(token)}`,
  };
}

/** An error index.js turns into INSUFFICIENT EVIDENCE rather than a crash. */
function baseError(baseProblem, message, testedBaseSha) {
  return Object.assign(new Error(message), { baseProblem, testedBaseSha });
}

/**
 * The LOCAL variant, for pre-flight. Same worktree, three deliberate differences.
 *
 * 1. NO FETCHES. createSandbox pulls `refs/pull/N/head` and the head SHA from origin because in
 *    CI the commit may not be local yet. Pre-flight's commit was made from the working tree
 *    thirty milliseconds ago by snapshot.js — it is definitionally local, there is no PR number
 *    to fetch, and the two fetches above keep the PARENT environment for credential reasons that
 *    pre-flight has no need to inherit. Dropping them removes the only network call and the only
 *    place this function would touch a secret.
 *
 * 2. A DIFFERENT DIRECTORY NAMESPACE. `preflight-<sha8>` never collides with `pr-<N>-<sha8>`, so
 *    a leftover pre-flight worktree can never be mistaken for — or removed by — a real run, and
 *    the two can be in flight at once on the same clone.
 *
 * 3. It takes the commit directly instead of a PR number, because there is no PR.
 *
 * Everything else is shared on purpose: the same clean env (`git worktree add` fires the repo's
 * post-checkout hook, which locally means husky and friends — silenced and secret-free), the same
 * force-remove-then-add, the same teardown.
 */
async function createLocalSandbox({ repoPath, sha, rootDir, deps = {} }) {
  const runFn = deps.run || run;
  if (!fs.existsSync(path.join(repoPath, '.git'))) {
    throw new Error(`${repoPath} is not a git repository (no .git).`);
  }
  const base = rootDir || path.join(repoPath, '.felix-worktrees');
  fs.mkdirSync(base, { recursive: true });
  const dir = path.join(base, `preflight-${sha.slice(0, 8)}`);
  const cleanEnv = buildCleanEnv();

  await runFn(`git worktree remove --force "${dir}" || true`, { cwd: repoPath, env: cleanEnv, timeoutMs: 60000 });
  const add = await runFn(`git worktree add --detach --force "${dir}" ${sha}`, {
    cwd: repoPath, env: cleanEnv, timeoutMs: 120000,
  });
  if (add.code !== 0) {
    throw new Error(`git worktree add failed: ${add.combined.slice(-500)}`);
  }
  logger.debug(`preflight sandbox at ${dir}`);

  return {
    dir,
    cleanEnv,
    async teardown() {
      try {
        await runFn(`git worktree remove --force "${dir}"`, { cwd: repoPath, env: cleanEnv, timeoutMs: 60000 });
      } catch (e) {
        logger.warn(`sandbox teardown: ${e.message}`);
      }
    },
  };
}

module.exports = { createSandbox, createLocalSandbox };
