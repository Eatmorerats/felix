/**
 * tier1.js — deterministic, non-LLM checks against the running PR code.
 *
 * Order: install → build/smoke → full test → targeted re-run of changed test
 * files → secrets scan. Each check yields:
 *   { name, tier:1, status:'pass'|'fail'|'skip', hard:boolean, detail, output }
 *
 * `hard` checks gate the verdict (a hard fail ⇒ NOT VERIFIED). Soft checks are
 * informational. Outputs are tailed and handed to the judge + the comment.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const picomatch = require('picomatch');
const { run, tail } = require('./util/exec');
const { LABELS, createClock } = require('./timing');
const { isSummaryLine, parseTestCount } = require('./test-count');
const { isFailureLine, readFailures } = require('./failed-tests');
const { buildCleanEnv } = require('./util/env');
const { resolveWorkdir } = require('./config');
const { wrapCommand, resolveIsolation } = require('./isolation');
const { oneFile } = require('./rerun');
const { buildDrivePlan, driveApp, completeDriveRows } = require('./drive');
const { runCrapCheck } = require('./crap');
const { runDepsCheck } = require('./deps');
const { planReruns, runReruns } = require('./after-tests');
const { logger } = require('./util/logger');
const { removeWorktree } = require('./util/worktree');

// Vendor-specific, high-signal secret shapes. A match here has a distinctive prefix
// that essentially never occurs in prose or fixtures, so flag it unconditionally.
const STRONG_PATTERNS = [
  { name: 'AWS access key', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'GitHub token', re: /gh[pousr]_[A-Za-z0-9]{36,}/ },
  { name: 'OpenAI key', re: /sk-(?:proj-)?[A-Za-z0-9]{20,}/ },
  { name: 'Slack token', re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'Google API key', re: /AIza[0-9A-Za-z_-]{35}/ },
  { name: 'Private key block', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
];

// Generic `name: "value"` assignment. This one USED to cry wolf: it matched ANY 16+
// char string assigned to a var named secret/password/token/api_key — including FAKE
// test fixtures whose whole purpose is to be asserted ABSENT (e.g.
// `token: 'super-secret-token'`, `token: 'tok-must-not-leak'`). Felix's own test file
// had to string-split a fixture to dodge it, which is the tell that the detector, not
// the fixtures, is wrong.
//
// The fix: a real credential is RANDOM; a fixture is dictionary words. So the captured
// VALUE must also clear a Shannon-entropy floor (and not be an obvious placeholder)
// before it counts — the same high-entropy discriminator gitleaks / truffleHog use.
// The `g` flag + a capture group let us test every assignment's value, not just the
// first match in the file.
const GENERIC_ASSIGN_RE = /(?:api[_-]?key|secret|password|token)\s*[:=]\s*['"]([A-Za-z0-9/+_-]{16,})['"]/gi;

// bits/char. Random hex ≈ 3.9+, base64 ≈ 4.5+; dictionary-word fixtures land ≈ 3.3.
// 3.5 sits in the gap with margin on both sides (verified against real + fake samples).
const GENERIC_ENTROPY_MIN = 3.5;

// Obvious non-secrets that could, in principle, still clear the entropy floor. A cheap
// second gate so a value that SCREAMS placeholder is skipped regardless of entropy.
const PLACEHOLDER_RE = /example|sample|placeholder|changeme|dummy|fake|redacted|your[-_]|xxxx|foobar|not[-_]?a?[-_]?real|replace[-_]?me|\bmock|\btest|(.)\1{7,}/i;

/** Shannon entropy in bits per character. 0 for empty. */
function shannonEntropy(s) {
  if (!s) return 0;
  const freq = Object.create(null);
  for (const ch of s) freq[ch] = (freq[ch] || 0) + 1;
  let h = 0;
  for (const ch in freq) {
    const p = freq[ch] / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Does a generic-assignment VALUE look like a real credential rather than a fixture?
 * Real secrets are high-entropy random strings; placeholders and fake test tokens are
 * low-entropy dictionary words. An explicit placeholder marker vetoes regardless.
 */
function looksLikeRealSecret(value) {
  if (PLACEHOLDER_RE.test(value)) return false;
  return shannonEntropy(value) >= GENERIC_ENTROPY_MIN;
}

/**
 * Mask a matched value for the PR comment: a public comment must never echo a secret
 * that might be real, but a bare "1 potential secret(s)" made the last two failures a
 * guessing game. Prefix + length is enough to locate it without leaking it.
 */
function maskSecret(v) {
  return `${v.slice(0, 4)}…(${v.length} chars)`;
}

// Back-compat export: the vendor shapes only (the generic one now has its own gate).
const SECRET_PATTERNS = STRONG_PATTERNS;

function subst(cmd, file) {
  return cmd.replace(/\{file\}/g, file);
}

/**
 * `expect` (used by smoke) is a substring the command's output MUST contain. It is matched
 * against the FULL captured output, never against the stored `output` field — that field is
 * tail(combined, 4000), so a build that prints "Listening on" first and then 50KB of bundler
 * noise would fail a perfectly correct expectation.
 */
async function runCheck({ name, hard, cmd, cwd, env, timeoutMs, isolation, network, expect = '' }) {
  const wanted = (expect || '').trim();
  if (!cmd || !cmd.trim()) {
    // A hard SKIP does not gate — verdict.js counts only `hard && status === 'fail'`. So an
    // expectation with nothing to assert against must FAIL, or it evaporates silently.
    if (wanted) {
      return {
        name, tier: 1, status: 'fail', hard,
        detail: `smoke.expect is configured (${JSON.stringify(wanted)}) but commands.smoke is empty — nothing to assert against`,
        output: '',
      };
    }
    return { name, tier: 1, status: 'skip', hard, detail: 'no command configured', output: '' };
  }
  const finalCmd = wrapCommand(cmd, { isolation, cwd, network });
  logger.step('T1', `${name}: ${cmd}${isolation && isolation.mode === 'docker' ? ' [docker]' : ''}`);
  // Only the test row is counted. Its total is printed last, past what `output` keeps.
  const counted = name === 'test';
  const r = await run(finalCmd, { cwd, env, timeoutMs, ...(counted ? { keepLine: isSummaryLine, keepFailure: isFailureLine } : {}) });
  const exited = r.code === 0 && !r.timedOut;
  const matched = !wanted || String(r.combined || '').includes(wanted);
  let detail;
  if (r.timedOut) detail = `timed out after ${timeoutMs}ms`;
  else if (!exited) detail = `exit ${r.code} in ${r.durationMs}ms`;
  else if (!matched) detail = `exit 0 in ${r.durationMs}ms but the expected output ${JSON.stringify(wanted)} was not found`;
  else detail = `exit ${r.code} in ${r.durationMs}ms`;
  return {
    name,
    tier: 1,
    status: exited && matched ? 'pass' : 'fail',
    hard,
    detail,
    output: tail(r.combined, 4000),
    // Under docker the container may still be running, and later steps need to know (after-tests.js).
    ...(r.timedOut ? { timedOut: true } : {}),
    ...(counted && !r.timedOut ? { tests: parseTestCount(r.keptLines) } : {}),
    ...(counted && !exited ? { failures: readFailures(r.failureLines) } : {}),
  };
}

/**
 * Scan the changed files on disk for secret-looking strings.
 * `hard` gates the verdict by default; pass hard:false to run it as an ADVISORY backstop when
 * an authoritative external scanner (secrets.externalScan) is configured as the real gate.
 */
/**
 * A reader for the files of one commit, straight from git's object store. No shell, so a file
 * name is only ever a file name. An unreadable COMMIT throws: every file would be skipped and
 * the scan would report clean.
 */
function blobReader(repoPath, sha) {
  const git = (args) => execFileSync('git', args, {
    cwd: repoPath, env: buildCleanEnv(), stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 128 * 1024 * 1024,
  });
  git(['cat-file', '-e', `${sha}^{commit}`]);
  return (filename) => git(['cat-file', 'blob', `${sha}:${filename}`]).toString('utf8');
}

function scanSecrets({ cwd, files, secretsCfg, hard = true, head }) {
  const fs = require('fs');
  const allow = (secretsCfg.allowFiles || []).map((g) => picomatch(g));
  const findings = [];
  // `head` = { repoPath, sha }: read what the PR committed instead of the files on disk.
  const read = head
    ? blobReader(head.repoPath, head.sha)
    : (filename) => fs.readFileSync(path.join(cwd, filename), 'utf8');
  for (const f of files) {
    if (f.status === 'removed') continue;
    if (allow.some((m) => m(f.filename))) continue;
    let text;
    try { text = read(f.filename); } catch { continue; }

    // Vendor shapes: any match is high-signal, flag it.
    for (const p of STRONG_PATTERNS) {
      const m = text.match(p.re);
      if (m) findings.push(`${f.filename}: ${p.name} — ${maskSecret(m[0])}`);
    }

    // Generic assignments: flag only values that actually look like credentials, so a
    // fake test token (a dictionary-word value) no longer fails CI. matchAll walks every
    // assignment in the file, not just the first.
    for (const m of text.matchAll(GENERIC_ASSIGN_RE)) {
      const value = m[1];
      if (looksLikeRealSecret(value)) {
        findings.push(`${f.filename}: Generic secret assignment — ${maskSecret(value)}`);
      }
    }
  }
  const deferred = hard ? '' : ' (advisory — external scanner is the gate)';
  return {
    name: 'secrets scan',
    tier: 1,
    status: findings.length ? 'fail' : 'pass',
    hard,
    detail: (findings.length ? `${findings.length} potential secret(s)` : 'no secrets in changed files') + deferred,
    // Bounded like every command check's output. `findings` grows with changed files x matches
    // per file, all of it PR-controlled, so unbounded it puts megabytes into the verdict log
    // payload. The judge prompt is defended separately and authoritatively in prompt.js
    // (clampRegion) — this is the belt to that suspenders, and it keeps log.js honest too.
    output: tail(findings.join('\n'), 4000),
  };
}

/** Changed test files matching the config's test filePattern. */
function changedTestFiles(files, config) {
  const pat = (config.test && config.test.filePattern) || '**/*.{test,spec}.*';
  const isTest = picomatch(pat);
  return files
    .filter((f) => f.status !== 'removed' && isTest(f.filename))
    .map((f) => f.filename);
}

/**
 * Where the base branch moved files to: old path -> new path between the PR head and HEAD (the
 * merge). Null when that cannot be read.
 */
function renamesSince(repoRoot, headSha) {
  const moved = new Map();
  try {
    const out = execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'diff', '-M', '--name-status', '-z', headSha, 'HEAD'], {
      cwd: repoRoot, env: buildCleanEnv(), stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024,
    }).toString('utf8').split('\0');
    // -z: status, path, and for a rename or copy a second path.
    for (let i = 0; i + 1 < out.length;) {
      const two = /^[RC]/.test(out[i]);
      if (out[i].startsWith('R')) moved.set(out[i + 1], out[i + 2]);
      i += two ? 3 : 2;
    }
  } catch (e) {
    logger.warn(`could not list renames since the PR head: ${e.message}`);
    return null;
  }
  return moved;
}

/**
 * Why the scan cannot be trusted because of where the merge put the PR's files, or ''. A file the
 * base moved may now sit where today's scanner rules do not look, and the head tree has only the
 * old rules, so neither scan settles it. Anything unknowable counts as moved.
 */
function relocationProblem(repoRoot, headSha, files) {
  const update = "secrets can't be checked under today's rules at the PR's paths — update the branch from the base and re-run";
  const moved = renamesSince(repoRoot, headSha);
  let tree;
  try {
    tree = new Set(execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'ls-tree', '-r', '--name-only', '-z', 'HEAD'], {
      cwd: repoRoot, env: buildCleanEnv(), stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024,
    }).toString('utf8').split('\0'));
  } catch (e) {
    logger.warn(`could not list the merged tree: ${e.message}`);
  }
  if (!moved || !tree) return `could not tell whether the base moved files this PR changed; ${update}`;
  const gone = files
    .filter((f) => f.status !== 'removed' && (moved.has(f.filename) || !tree.has(f.filename)))
    .map((f) => `${f.filename} -> ${moved.get(f.filename) || 'not in the merged tree'}`);
  if (!gone.length) return '';
  const more = gone.length > 5 ? `, and ${gone.length - 5} more` : '';
  return `the base moved files this PR changed (${gone.slice(0, 5).join(', ')}${more}); ${update}`;
}

/**
 * Run the adopter's external scanner against the PR head as committed, in a throwaway worktree
 * of the head alone. No hooks, no credentials. Failing to build it fails the scan: this is the
 * gate, so it cannot be skipped quietly.
 */
async function externalScanAtHead(check, { repoPath, sha, workdir }) {
  const dir = path.join(repoPath, '.felix-worktrees', `scan-${String(sha).slice(0, 8)}`);
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: repoPath, env: buildCleanEnv(), stdio: 'pipe',
  });
  const remove = () => removeWorktree({ dir, repoPath, env: buildCleanEnv() });
  try {
    await remove();
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    git('worktree', 'add', '--detach', '--force', dir, sha);
    return await runCheck({ ...check, cwd: resolveWorkdir(dir, workdir) });
  } catch (e) {
    return {
      name: check.name, tier: 1, status: 'fail', hard: check.hard,
      detail: `could not scan the PR head: ${e.message}`, output: '',
    };
  } finally {
    try { await remove(); } catch (e) { logger.warn(`scan worktree teardown: ${e.message}`); }
  }
}

/**
 * In CI, scan BOTH trees and fail if either does. Each sees something the other cannot: the
 * merged tree has the rules and allowlists the base has added since this branch was cut, and
 * the head has the PR's files where the PR put them, before the base could move one into a
 * folder the scanner skips.
 */
async function externalScanBoth(check, head, { repoRoot, files }) {
  // Asked before either scan runs, since a scanner can execute files from the tree it is in.
  const relocated = relocationProblem(repoRoot, head.sha, files);
  const merged = await runCheck(check);
  const atHead = await externalScanAtHead(check, head);
  const failed = [];
  if (merged.status !== 'pass') failed.push(`merged tree: ${merged.detail}`);
  if (atHead.status !== 'pass') {
    // A scanner or rules file that exists only on the base fails here too, and looks the same.
    failed.push(`PR-head tree: ${atHead.detail} (if the scanner or its rules are newer than this branch, `
      + 'update the branch from the base)');
  }
  return {
    ...merged,
    ...(atHead.timedOut ? { timedOut: true } : {}),
    status: failed.length || relocated ? 'fail' : 'pass',
    detail: [failed.length ? `failed in the ${failed.join('; and in the ')}` : '', relocated].filter(Boolean).join('; ')
      || 'passed in the merged and PR-head trees',
    output: `[merged tree]\n${tail(merged.output, 1900)}\n[PR-head tree]\n${tail(atHead.output, 1900)}`,
  };
}

async function runTier1({ cwd, repoRoot, env, config, files, repoPath, baseSha, headSha, filesAll, secretsAtHead = false, oldSha, fastMs, clock = createClock() }) {
  const c = config.commands || {};
  const t = config.timeouts || {};
  // A step with no command did not run, so it is not timed as if it had.
  const timed = (label, cmd, step) => (cmd && cmd.trim() ? clock.time(label, step) : step());
  const isolation = resolveIsolation(config);
  // Changed-file paths from the GitHub API are REPO-ROOT-relative, but `cwd` has been
  // resolved through config.workdir. Joining them under a workdir points at a directory
  // that does not exist, every read throws, and the scan reports a clean pass. Default to
  // cwd so the (overwhelmingly common) workdir:"." case is byte-identical.
  //
  // The fallback is fail-closed where it matters. With workdir ".", cwd IS the repo root and
  // defaulting is exactly right. With a workdir set, defaulting would silently scan a
  // directory the changed files do not live in and report a clean pass — so refuse instead.
  // A caller that forgets to thread repoRoot gets a loud error, not a blind gate.
  const workdir = ((config.workdir || '.') + '').trim();
  if (!repoRoot && workdir && workdir !== '.') {
    throw new Error(
      `runTier1: config.workdir is ${JSON.stringify(workdir)} but no repoRoot was supplied. `
      + 'Changed-file paths are repo-root-relative; scanning from the workdir would read nothing '
      + 'and report "no secrets in changed files". Pass repoRoot (the sandbox root).'
    );
  }
  const scanRoot = repoRoot || cwd;
  // Opt-in "drive" step (R1): boot the app + probe routes. When enabled, a build
  // failure means we can't boot, so the build is promoted to a HARD gate below.
  const drivePlan = buildDrivePlan(config);
  const results = [];
  if (isolation.mode === 'docker') {
    logger.info(`isolation: docker (${isolation.image}, net-deny except install)`);
  }

  // Read from git now, while nothing from the PR has run; used at the very end.
  const reruns = planReruns({ root: scanRoot, oldSha, headSha, config, files });

  // ── Secrets FIRST, before a single line of PR code runs. ───────────────────────────────
  // Nothing from the PR has executed yet. In CI the worktree is the head MERGED with the base,
  // so `secretsAtHead` reads the head commit's blobs instead: a file the base renamed would
  // otherwise be missing at its PR path and skipped. Pre-flight's worktree is its head as is.
  // Every later step (install, build, test, lint…) runs the PR's own scripts, and any of them can rewrite the
  // file the scan is about to read. Gathering this evidence last meant a PR could plant a
  // real key and `sed` it away in its own postinstall.
  //
  // The external scanner moves too, and that is the load-bearing half: `install` runs the
  // PR's postinstall, so ANY position after install is equally bypassable. If a repo's
  // scanner only exists after `npm install`, then the party being gated supplies the gate —
  // that configuration was never sound. Note the external scan already ran with network
  // 'deny', so a fetch-on-demand `npx <scanner>` never worked in docker mode either.
  const secretsCfg = config.secrets || {};
  const head = secretsAtHead ? { repoPath, sha: headSha } : undefined;
  const externalScan = (secretsCfg.externalScan || '').trim();
  await clock.time(LABELS.secrets, async () => {
    if (externalScan) {
      const check = {
        name: 'secrets scan (external)', hard: true, cmd: externalScan, cwd, env,
        timeoutMs: t.testMs || 600000, isolation, network: 'deny',
      };
      results.push(head
        ? await externalScanBoth(check, { ...head, workdir: config.workdir }, { repoRoot: scanRoot, files: filesAll || files })
        : await runCheck(check));
      // Felix defers rather than double-gating (R4) — the external scanner is the gate.
      results.push(scanSecrets({ cwd: scanRoot, files, secretsCfg, hard: false, head }));
    } else {
      results.push(scanSecrets({ cwd: scanRoot, files, secretsCfg, head }));
    }
  });

  // Where each targeted test file is in THIS tree: the newer base may have renamed it, and the
  // API still names it by its PR path. Resolved now, before any PR code can touch the repo.
  const changed = changedTestFiles(files, config).slice(0, 10);
  // "Is it there" is asked of the committed tree, not the disk: a tracked symlink whose target
  // install or preTest generates does not exist on disk yet.
  const inTree = (file) => {
    try {
      return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'ls-tree', '--name-only', '-z', 'HEAD', '--', file], {
        cwd: scanRoot, env: buildCleanEnv(), stdio: ['ignore', 'pipe', 'ignore'],
      }).length > 0;
    } catch {
      return true; // no tree to ask (not a repo): run it, as before
    }
  };
  const moved = changed.every(inTree) ? new Map() : renamesSince(scanRoot, headSha) || new Map();
  const targets = changed.map((file) => ({ file, at: inTree(file) ? file : moved.get(file) }));

  // Install is the only step allowed network access (to fetch dependencies).
  const install = await timed(LABELS.install, c.install, () => runCheck({
    name: 'install', hard: true, cmd: c.install, cwd, env,
    timeoutMs: t.installMs || 300000, isolation, network: 'allow',
  }));
  results.push(install);

  // If install failed there's no point running the rest — bail with skips.
  if (install.status === 'fail') {
    logger.warn('install failed — skipping build/test (INSUFFICIENT EVIDENCE territory)');
    // 'secrets scan' is deliberately NOT in this list — the real scan already ran, above.
    // Re-adding it here would emit a second row with the same name, a `skip` claiming
    // "install failed" sitting next to a genuine `fail`.
    for (const name of ['build/smoke', 'test']) {
      results.push({ name, tier: 1, status: 'skip', hard: name === 'test', detail: 'install failed', output: '' });
    }
    // Configured page loads and flows never got their turn: say so with a row each, so the
    // verdict cannot read their absence as "nothing was asked for".
    return { results: completeDriveRows(config, results), installFailed: true };
  }

  if (c.preTest && c.preTest.trim()) {
    results.push(await clock.time(LABELS.preTest, () => runCheck({ name: 'preTest', hard: true, cmd: c.preTest, cwd, env, timeoutMs: t.testMs || 600000, isolation, network: 'deny' })));
  }

  // smoke.expect is now ASSERTED, not merely a switch that promotes the build to hard.
  // It is a wiring/liveness check, NOT a security control — the output it matches against
  // is produced by the code under review, so `echo "Listening on"` satisfies it.
  const smokeExpect = (config.smoke && config.smoke.expect) || '';
  results.push(await timed(LABELS.build, c.smoke, () => runCheck({
    name: 'build/smoke', hard: Boolean((smokeExpect && smokeExpect.trim()) || drivePlan),
    cmd: c.smoke, cwd, env, timeoutMs: (config.smoke && config.smoke.timeoutMs) || 60000, isolation, network: 'deny',
    expect: smokeExpect,
  })));

  const testStarted = Date.now();
  const testResult = await timed(LABELS.test, c.test, () => runCheck({ name: 'test', hard: true, cmd: c.test, cwd, env, timeoutMs: t.testMs || 600000, isolation, network: 'deny' }));
  const testMs = Date.now() - testStarted;
  results.push(testResult);

  // CRAP (opt-in, soft): flag changed functions that are complex AND under-tested.
  // The enabled gate is FIRST — when off, NOTHING is pushed, so the verdict is
  // byte-identical to a build without this check. When on, it runs the suite once
  // more under coverage (c8) + measures cyclomatic complexity (escomplex) on the
  // changed functions. A failing suite makes coverage meaningless, so skip then.
  if (config.crap && config.crap.enabled) {
    if (testResult.status !== 'pass') {
      results.push({ name: 'crap', tier: 1, status: 'skip', hard: false, detail: 'crap: tests did not pass — coverage would be meaningless, not scoring', output: '' });
    } else {
      results.push(await clock.time(LABELS.crap, () => runCrapCheck({
        cwd, env, testCmd: c.test, files,
        threshold: config.crap.threshold,
        isolationMode: isolation.mode,
        run, timeoutMs: t.testMs || 600000,
      })));
    }
  }

  // Dependency-direction check (opt-in, soft/advisory). Gate FIRST so a disabled repo
  // builds no graph and its verdict stays byte-identical — nothing is pushed here at all.
  // It cruises pristine base+head worktrees itself (not `cwd`), so no sandbox dir is passed.
  // filesAll MUST be the FULL changed-file list — no fallback to the behavioral `files`
  // subset (a filtered list would miss renames and phantom-flag; runDepsCheck SKIPs on absence).
  if (config.deps && config.deps.enabled) {
    results.push(await clock.time(LABELS.deps, () => runDepsCheck({
      repoPath, baseSha, headSha, filesAll, config, run,
      timeoutMs: config.deps.timeoutMs || 120000,
    })));
  }

  // Drive the running app (R1, opt-in): boot it and probe declared routes. These
  // are HARD checks — a 500/404/blank boot on a declared route → NOT VERIFIED.
  if (drivePlan) {
    logger.info(`drive: booting the app and probing ${drivePlan.routes.length} route(s)`);
    const drive = await clock.time(LABELS.drive, () => driveApp({ cwd, env, plan: drivePlan }));
    results.push(...drive.results);
  }

  // Tier 2 static signals (soft) — lint + typecheck feed the judge as extra
  // evidence but never gate the verdict on their own.
  if (c.lint && c.lint.trim()) {
    results.push(await clock.time(LABELS.lint, () => runCheck({ name: 'lint', hard: false, cmd: c.lint, cwd, env, timeoutMs: t.testMs || 600000, isolation, network: 'deny' })));
  }
  if (c.typecheck && c.typecheck.trim()) {
    results.push(await clock.time(LABELS.typecheck, () => runCheck({ name: 'typecheck', hard: false, cmd: c.typecheck, cwd, env, timeoutMs: t.testMs || 600000, isolation, network: 'deny' })));
  }

  // Targeted re-run of changed test files (soft, fast signal).
  const targeted = new Map(); // where the file is now -> how its own re-run went
  if (targets.length && c.testOne && c.testOne.trim()) {
    for (const { file, at } of targets) {
      if (!at) {
        results.push({
          name: `testOne: ${file}`, tier: 1, status: 'skip', hard: false,
          detail: 'not run: the file is not in the merged tree and no new path for it was found', output: '',
        });
        continue;
      }
      const started = Date.now();
      const one = await clock.time(LABELS.testOne, () => runCheck({
        name: `testOne: ${file}`, hard: false,
        cmd: oneFile(c.testOne, at) || subst(c.testOne, at), cwd, env, timeoutMs: t.testOneMs || 180000, isolation, network: 'deny',
      }));
      targeted.set(at, { status: one.status, ms: Date.now() - started });
      results.push(one);
    }
  }

  // The old tests, and planted bugs (both soft). LAST, because they change files and put them back.
  // Neither says anything when the tests failed: that is already reported.
  if (testResult.status === 'pass') {
    results.push(...await runReruns(reruns, {
      root: scanRoot, cwd, env, isolation, config, files: filesAll || files, testMs, targeted, fastMs, earlier: results, clock,
    }));
  }

  // (Secrets ran FIRST — see the top of this function for why.)

  // A configured page load or flow with no row (no start command, the app would not boot) gets a
  // required "did not run" row here, since driveApp is never reached when drivePlan is null.
  return { results: completeDriveRows(config, results), installFailed: false };
}

module.exports = {
  runTier1, scanSecrets, changedTestFiles, SECRET_PATTERNS,
  shannonEntropy, looksLikeRealSecret,
};
