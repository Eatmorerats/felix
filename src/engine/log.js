/**
 * log.js — best-effort write of one felix_verdicts row to Supabase.
 *
 * Per .env.example: if Supabase env is missing, Felix WARNS and CONTINUES.
 * Logging must never block a verdict.
 */

const { logger } = require('./util/logger');
const { getSupabaseCreateClient } = require('./preload');

/** Build a Supabase client, or null (with a warning) if the env isn't configured. */
function client(env = process.env) {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    logger.warn('Supabase not configured — set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY to log/read verdicts.');
    return null;
  }
  // Preloaded at startup, never require()d here: this function runs from finalize(),
  // i.e. AFTER untrusted PR code has executed, and a first-time load at that point can
  // be hijacked by a planted module running in-process with this very key (F5).
  const createClient = getSupabaseCreateClient();
  if (!createClient) {
    logger.warn('@supabase/supabase-js is not installed — skipping the verdict log.');
    return null;
  }
  // createClient CAN THROW, and every caller below builds its client OUTSIDE its try/catch — so
  // for a while this function was the one hole in "logging must never block a verdict". It cost a
  // real run: supabase-js constructs a RealtimeClient inside createClient, which on Node < 22
  // throws "Node.js 20 detected without native WebSocket support", and Felix died at exit 3 with a
  // spec already loaded and nothing graded. Felix never opens a realtime socket — it only speaks
  // PostgREST — so the crash was pure collateral from a constructor we do not use.
  //
  // Returning null routes the failure into the path that ALREADY reasons about an unreachable
  // store: the verdict log skips, and fetchPriorRuns reports `available:false`, which advisory mode
  // warns about and GATING MODE REFUSES. So this is not a bypass — it fails closed exactly where
  // closing matters, instead of taking the whole run down where it does not.
  try {
    return createClient(url, key);
  } catch (e) {
    logger.warn(`Supabase client could not be constructed — continuing without the store: ${e.message}`);
    return null;
  }
}

async function logVerdict(row, env = process.env) {
  const supabase = client(env);
  if (!supabase) return { logged: false };  // logging must never block a verdict
  try {
    const { error } = await supabase.from('felix_verdicts').insert(row);
    if (error) {
      logger.warn(`verdict log failed: ${error.message}`);
      return { logged: false };
    }
    logger.debug('verdict logged to Supabase');
    return { logged: true };
  } catch (e) {
    logger.warn(`verdict log error: ${e.message}`);
    return { logged: false };
  }
}

/**
 * Read the prior-run state one PR's freeze and attempt cap depend on.
 *
 * THIS READ IS NOT BEST-EFFORT THE WAY logVerdict IS, and the difference is the whole reason
 * it lives in its own function. `logVerdict` may fail silently because a lost log costs a row
 * of history. A lost READ costs the security property: if Felix cannot tell what criteria it
 * pinned or how many times it has already graded this PR, then "the spec did not change" and
 * "this PR has attempts left" are both unproven, and returning them as true would be a
 * fail-open on the two controls that exist precisely because the author can edit the rubric
 * and the judge is stochastic.
 *
 * So this reports `available` separately from its data, and never conflates "the store says
 * there are no prior runs" (available: true, nothing pinned — a legitimate first run) with
 * "the store did not answer" (available: false). index.js decides what to do with the
 * difference: advisory mode warns and proceeds, gating mode refuses. That call belongs to the
 * caller because only it knows whether a verdict here can block a merge.
 *
 * @returns {{available:boolean, baselineFingerprint:string|null, judgeAttempts:number, reason:string|null}}
 */
async function fetchPriorRuns({ repo, prNumber }, env = process.env) {
  const unavailable = (reason) => ({ available: false, baselineFingerprint: null, judgeAttempts: 0, reason });
  const supabase = client(env);
  if (!supabase) return unavailable('Supabase is not configured');
  try {
    const { data, error } = await supabase
      .from('felix_verdicts')
      .select('spec_fingerprint, judge_attempted, created_at')
      .eq('repo', repo)
      .eq('pr_number', prNumber)
      .order('created_at', { ascending: true });
    if (error) {
      logger.warn(`fetchPriorRuns failed: ${error.message}`);
      return unavailable(error.message);
    }
    const rows = data || [];
    // EARLIEST non-null wins. The baseline is the criteria set of the first run that actually
    // graded something; later rows carry later fingerprints, and taking one of those would let
    // a drifted spec re-pin itself simply by being logged.
    const first = rows.find((r) => r && r.spec_fingerprint);
    return {
      available: true,
      baselineFingerprint: first ? first.spec_fingerprint : null,
      // Counts ATTEMPTS, not runs: a run that skipped the judge (triage, no spec, fork) costs
      // no roll of the dice and must not consume budget.
      judgeAttempts: rows.filter((r) => r && r.judge_attempted).length,
      reason: null,
    };
  } catch (e) {
    logger.warn(`fetchPriorRuns error: ${e.message}`);
    return unavailable(e.message);
  }
}

/**
 * Earlier test counts, for the "Fewer tests ran" line: this PR's own runs, and the runs on the
 * given commits (the final commits of merged PRs), newest first. Best-effort like logVerdict,
 * because the line is information only.
 *
 * The counts are read out of the stored tier1_results, so there is no column of their own.
 */
async function fetchEarlierTests({ repo, prNumber, headShas = [] }, env = process.env) {
  const none = { available: false, own: [], onHeads: [] };
  const supabase = client(env);
  if (!supabase) return none;
  const read = async (narrow) => {
    const { data, error } = await narrow(supabase
      .from('felix_verdicts')
      .select('pr_number, head_sha, created_at, tier1_results')
      .eq('repo', repo))
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw new Error(error.message);
    const rows = [];
    for (const r of data || []) {
      const test = Array.isArray(r.tier1_results) && r.tier1_results.find((c) => c && c.name === 'test');
      const ran = test && test.status === 'pass' && test.tests ? test.tests.ran : null;
      if (Number.isInteger(ran) && ran >= 0) rows.push({ prNumber: r.pr_number, headSha: r.head_sha, ran });
    }
    return rows;
  };
  try {
    return {
      available: true,
      own: await read((q) => q.eq('pr_number', prNumber)),
      onHeads: headShas.length ? await read((q) => q.in('head_sha', headShas)) : [],
    };
  } catch (e) {
    logger.warn(`fetchEarlierTests failed: ${e.message}`);
    return none;
  }
}

/** Record the post-merge outcome (clean | defect) on a PR's verdict rows. */
async function recordOutcome({ repo, prNumber, outcome }, env = process.env) {
  const supabase = client(env);
  if (!supabase) return { updated: 0 };
  try {
    const { data, error } = await supabase
      .from('felix_verdicts')
      .update({ outcome, outcome_recorded_at: new Date().toISOString() })
      .eq('repo', repo)
      .eq('pr_number', prNumber)
      .select('id');
    if (error) { logger.warn(`recordOutcome failed: ${error.message}`); return { updated: 0 }; }
    return { updated: (data || []).length };
  } catch (e) {
    logger.warn(`recordOutcome error: ${e.message}`);
    return { updated: 0 };
  }
}

/** Fetch verdict + outcome rows (optionally for one repo) for calibration. */
async function fetchVerdicts({ repo } = {}, env = process.env) {
  const supabase = client(env);
  if (!supabase) return [];
  // PostgREST caps a select at ~1000 rows; paginate with a stable order so the
  // metrics aren't silently truncated or ordering-dependent.
  const PAGE = 1000;
  const all = [];
  try {
    for (let from = 0; ; from += PAGE) {
      let q = supabase
        .from('felix_verdicts')
        .select('verdict, outcome, pr_number, created_at')
        .order('created_at', { ascending: true })
        .range(from, from + PAGE - 1);
      if (repo) q = q.eq('repo', repo);
      const { data, error } = await q;
      if (error) { logger.warn(`fetchVerdicts failed: ${error.message}`); break; }
      if (!data || data.length === 0) break;
      all.push(...data);
      if (data.length < PAGE) break;
    }
    return all;
  } catch (e) {
    logger.warn(`fetchVerdicts error: ${e.message}`);
    return all;
  }
}

module.exports = { logVerdict, recordOutcome, fetchVerdicts, fetchPriorRuns, fetchEarlierTests };
