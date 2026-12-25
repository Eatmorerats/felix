/**
 * desk.js — the review desk: one place that decides which outside AI reviewer looks at which PR.
 *
 * Runs on a private machine on a timer, NOT inside a PR's CI job. It never checks out, installs or
 * executes pull request code, so its token never shares a machine step with untrusted code.
 *
 * The work is keyed on (repo, PR, head commit), not on whoever opened the PR, so any number of
 * agent sessions share one queue and one count.
 *
 * Three rules hold everywhere below:
 *   1. A green check is never evidence of a review. CodeRabbit's rate-limit check passes by design.
 *      Only a review, or a reviewer's own comment about THIS commit, counts.
 *   2. It never buys anything. When every included allowance is used, the PR waits.
 *   3. Watch mode is the default. Without `live` it writes to GitHub zero times.
 */

const fs = require('fs');
const path = require('path');
const picomatch = require('picomatch');
const { logger } = require('./util/logger');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const STATUS_CONTEXT = 'Felix review desk';

const DEFAULT_REVIEWERS = {
  coderabbit: {
    trigger: '@coderabbitai review',
    logins: ['coderabbitai[bot]'],
    // Below CodeRabbit's documented 5 an hour and under the ~30 a week where its refill slows.
    limits: { hour: 4, week: 28 },
    cooldownMinutes: 60,
    waitFor: true,
  },
  codex: {
    trigger: '@codex review',
    logins: ['chatgpt-codex-connector[bot]'],
    // OpenAI does not publish the Plus allowance; this is a guess that a refusal will correct.
    limits: { week: 15 },
    cooldownMinutes: 24 * 60,
  },
  greptile: {
    trigger: '@greptileai',
    logins: ['greptile-apps[bot]'],
    // 50 free credits a month at 1 each, leaving a few for hand-requested reviews.
    limits: { month: 45 },
    cooldownMinutes: 24 * 60,
  },
};

const DEFAULTS = {
  repos: [],
  order: ['coderabbit', 'codex', 'greptile'],
  settleMinutes: 10,        // let a burst of pushes finish before spending a review
  waitMinutes: 60,          // how long to hold a PR for a `waitFor` reviewer before falling back
  answerMinutes: 45,        // no answer after this long: move on to the next reviewer
  felixCheck: 'Felix verdict',
  felixGraceMinutes: 45,    // Felix never reported: stop waiting for it and say so
  maxRequestsPerPR: 2,
  sensitiveReviewers: 2,
  maxRequestsPerSensitivePR: 4,
  skipGlobs: ['**/*.md', '**/*.txt', 'docs/**', '.planning/**'],
  sensitiveGlobs: [],
};

const LIMIT_RE = /rate[- ]limit(ed)?|review limit reached|usage limits? (have|has) been reached|reached your .{0,40}limit|out of (free )?credits|no credits (left|remaining)|credits must be used/i;
const SKIP_RE = /review skipped|reviews? (are )?paused|does not receive automatic reviews/i;
const CLEAN_RE = /no actionable comments were generated/i;

function loadDeskConfig(raw) {
  const cfg = { ...DEFAULTS, ...raw };
  cfg.repos = (raw.repos || []).map((r) => (typeof r === 'string' ? { name: r } : { ...r }));
  if (!cfg.repos.length) throw new Error('desk config: "repos" is empty');
  for (const r of cfg.repos) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(r.name || '')) throw new Error(`desk config: bad repo name "${r.name}"`);
  }
  cfg.reviewers = {};
  for (const name of cfg.order) {
    const merged = { ...DEFAULT_REVIEWERS[name], ...((raw.reviewers || {})[name] || {}) };
    if (!merged.trigger || !merged.logins) throw new Error(`desk config: unknown reviewer "${name}"`);
    if (/--use-credits/i.test(merged.trigger)) {
      throw new Error(`desk config: "${name}" trigger would spend paid credits; the desk never buys reviews`);
    }
    if (!merged.limits || !Object.keys(merged.limits).length) {
      throw new Error(`desk config: "${name}" needs a limit`);
    }
    cfg.reviewers[name] = merged;
  }
  return cfg;
}

// ── The ledger ──────────────────────────────────────────────────────────────

const emptyState = () => ({ version: 1, seen: {}, entries: [], cooldowns: {} });

function loadState(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return emptyState();
    throw e;
  }
  // A damaged ledger must stop the desk. Starting from zero would forget every review already spent.
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) { throw new Error(`desk ledger ${file} is damaged: ${e.message}`); }
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
    throw new Error(`desk ledger ${file} is not a version 1 ledger`);
  }
  return { ...emptyState(), ...parsed };
}

function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}

const SPENT = new Set(['requested', 'done', 'no_answer']);

function usage(state, reviewer, now) {
  const month = new Date(now).toISOString().slice(0, 7);
  const mine = state.entries.filter((e) => e.reviewer === reviewer && SPENT.has(e.status));
  return {
    hour: mine.filter((e) => now - e.at < HOUR).length,
    week: mine.filter((e) => now - e.at < 7 * DAY).length,
    month: mine.filter((e) => new Date(e.at).toISOString().slice(0, 7) === month).length,
  };
}

/** Null when the reviewer can take a PR now, otherwise the plain-English reason it cannot. */
function unavailable(cfg, state, name, repo, now) {
  const r = cfg.reviewers[name];
  if (repo.reviewers && !repo.reviewers.includes(name)) return 'not allowed on this repo';
  if ((state.cooldowns[name] || 0) > now) return 'said its limit was reached';
  const used = usage(state, name, now);
  for (const [window, max] of Object.entries(r.limits)) {
    if (used[window] >= max) return `${used[window]} of ${max} used this ${window}`;
  }
  return null;
}

// ── Reading what reviewers actually did ─────────────────────────────────────

/**
 * What one reviewer did on this commit: 'done', 'limited', or null for nothing yet.
 * `since` is when the desk asked, or null if it never did.
 */
function readOutcome(reviewer, { sha, reviews, comments, since }) {
  const mine = (x) => x.user && reviewer.logins.includes(x.user.login);
  const time = (c) => Date.parse(c.updated_at || c.created_at);

  const review = reviews.find((r) => mine(r) && r.commit_id === sha && r.state !== 'PENDING');
  if (review) return { status: 'done', at: Date.parse(review.submitted_at) };

  const own = comments.filter(mine);
  // CodeRabbit posts no review object when it finds nothing; its comment names the commit instead.
  const clean = own.find((c) => CLEAN_RE.test(c.body) && c.body.includes(sha));
  if (clean) return { status: 'done', at: time(clean) };

  if (since == null) return null;
  const answers = own.filter((c) => time(c) >= since);
  const limited = answers.find((c) => LIMIT_RE.test(c.body));
  if (limited) return { status: 'limited', at: time(limited) };
  // Codex and Greptile may answer a clean PR with a comment only. CodeRabbit is held to the
  // stricter rule above, because it also posts "review triggered" acknowledgements.
  if (!reviewer.waitFor) {
    const said = answers.find((c) => c.body.trim() && !SKIP_RE.test(c.body));
    if (said) return { status: 'done', at: time(said) };
  }
  return null;
}

/**
 * Bring the ledger up to date with what reviewers did on one PR's latest commit.
 * Safe to repeat. Returns the reviewers who have finished.
 */
function settle({ cfg, state, repo, pr, reviews, comments, now }) {
  const sha = pr.head.sha;
  const key = `${repo.name}#${pr.number}`;
  const onSha = state.entries.filter((e) => e.key === key && e.sha === sha);
  const reviewedBy = [];
  for (const [name, reviewer] of Object.entries(cfg.reviewers)) {
    const asked = onSha.filter((e) => e.reviewer === name).pop();
    // Already settled, or rehearsed in watch mode, where the answer is assumed.
    if (asked && asked.status === 'done') { reviewedBy.push(name); continue; }
    const got = readOutcome(reviewer, { sha, reviews, comments, since: asked ? asked.at : null });
    if (got && got.status === 'done') {
      reviewedBy.push(name);
      if (asked) asked.status = 'done';
      else state.entries.push({ key, sha, reviewer: name, at: got.at, status: 'done', observed: true });
    } else if (got && asked && asked.status === 'requested') {
      asked.status = 'limited';
      state.cooldowns[name] = now + reviewer.cooldownMinutes * MIN;
    } else if (asked && asked.status === 'requested' && now - asked.at > cfg.answerMinutes * MIN) {
      asked.status = 'no_answer';
    }
  }
  return reviewedBy;
}

// ── Deciding ────────────────────────────────────────────────────────────────

/**
 * One PR, one decision. Reads and updates `state` but does no network or disk work.
 * @returns {{action:'ask'|'wait'|'hold'|'done'|'none', reviewer?:string, why:string, reviewedBy:string[]}}
 */
function decide({ cfg, state, repo, pr, files, checks, reviews, comments, now }) {
  const sha = pr.head.sha;
  const key = `${repo.name}#${pr.number}`;
  const seen = state.seen[key];
  if (!seen || seen.sha !== sha) state.seen[key] = { sha, at: now };
  const age = now - state.seen[key].at;
  const out = (action, why, extra = {}) => ({ action, why, reviewedBy: [], ...extra });

  if (pr.draft) return out('none', 'draft');
  if (!pr.head.repo || pr.head.repo.full_name !== repo.name) return out('none', 'from a fork');
  if (!files.length) return out('wait', 'GitHub returned no changed files');

  const names = files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  const skip = picomatch(repo.skipGlobs || cfg.skipGlobs, { dot: true });
  if (names.every((n) => skip(n))) return out('none', 'documents only');

  const reviewedBy = settle({ cfg, state, repo, pr, reviews, comments, now });
  const ledger = state.entries.filter((e) => e.key === key);
  const onSha = ledger.filter((e) => e.sha === sha);

  const sensitive = names.some((n) => picomatch(repo.sensitiveGlobs || cfg.sensitiveGlobs, { dot: true })(n));
  const reachable = cfg.order.filter((n) => !repo.reviewers || repo.reviewers.includes(n)).length;
  const need = sensitive ? cfg.sensitiveReviewers : 1;
  const done = (action, why, extra = {}) => out(action, why, { reviewedBy, sensitive, need, ...extra });
  if (reviewedBy.length >= need) return done('done', `reviewed by ${reviewedBy.join(' and ')}`);

  if (reachable < need) {
    return done('hold', `sensitive files need ${need} reviewers but this repo allows only ${reachable}`);
  }
  const pending = onSha.find((e) => e.status === 'requested');
  if (pending) return done('wait', `waiting for ${pending.reviewer} to answer`);
  if (age < cfg.settleMinutes * MIN) return done('wait', 'new commit, letting pushes settle');

  const felixName = repo.felixCheck === undefined ? cfg.felixCheck : repo.felixCheck;
  let felixNote = '';
  if (felixName) {
    const felix = checks.find((c) => c.name === felixName);
    if (!felix || felix.status !== 'completed') {
      if (age < cfg.felixGraceMinutes * MIN) return done('wait', 'waiting for Felix to finish');
      if (felix) return done('hold', 'Felix is still running after its time limit');
      felixNote = ' (Felix never reported)';
    }
  }
  const broken = checks.find((c) => c.status === 'completed' && ['failure', 'timed_out'].includes(c.conclusion));
  if (broken) return done('hold', `"${broken.name}" failed, so no review is spent yet`);

  const requests = ledger.filter((e) => !e.observed && SPENT.has(e.status)).length;
  const max = sensitive ? cfg.maxRequestsPerSensitivePR : cfg.maxRequestsPerPR;
  if (requests >= max) return done('hold', `already used its ${max} reviews; needs a person`);

  // One refusal or silence per commit is enough: do not ask the same reviewer again for it.
  const tried = new Set([...onSha.map((e) => e.reviewer), ...reviewedBy]);
  const blocked = [];
  for (const name of cfg.order) {
    if (tried.has(name)) continue;
    const why = unavailable(cfg, state, name, repo, now);
    if (!why) return done('ask', `next in line${felixNote}`, { reviewer: name });
    if (cfg.reviewers[name].waitFor && !sensitive && why !== 'not allowed on this repo'
        && age < cfg.waitMinutes * MIN) {
      return done('wait', `${name} is free soon (${why})`);
    }
    blocked.push(`${name}: ${why}`);
  }
  return done('hold', blocked.length ? `no free review left (${blocked.join('; ')})` : 'every reviewer was tried');
}

// ── Running ─────────────────────────────────────────────────────────────────

function createOnly(file, text) {
  try {
    fs.writeFileSync(file, text, { flag: 'wx' });
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
}

/**
 * One run at a time. Returns a token to release with, or null if another run holds the lock.
 * A lock older than 30 minutes belongs to a run that died. Replacing it happens under a second
 * lock and re-checks the age, so two runs cannot both take over the same dead one.
 */
function takeLock(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const token = `${process.pid}-${Date.now()}-${Math.random()}`;
  if (createOnly(file, token)) return token;
  const guard = `${file}.recover`;
  if (!createOnly(guard, token)) return null;
  try {
    const age = Date.now() - fs.statSync(file).mtimeMs;
    if (age < 30 * MIN) return null;
    logger.warn('desk: replacing a lock left by a run that died');
    fs.rmSync(file, { force: true });
    return createOnly(file, token) ? token : null;
  } catch (e) {
    if (e.code === 'ENOENT') return null; // released just now; the next run will take it
    throw e;
  } finally {
    fs.rmSync(guard, { force: true });
  }
}

function releaseLock(file, token) {
  try {
    if (fs.readFileSync(file, 'utf8') === token) fs.rmSync(file, { force: true });
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

async function runDesk({ config, stateFile, live = false, gh, now = Date.now() }) {
  const cfg = loadDeskConfig(config);
  // Watch mode keeps its own ledger, so rehearsed requests never count as real ones.
  const file = live ? stateFile : stateFile.replace(/(\.json)?$/, '.watch.json');
  const lock = `${file}.lock`;
  const token = takeLock(lock);
  if (!token) return { live, skipped: 'another run is in progress', rows: [], errors: [] };
  try {
    const state = loadState(file);
    const rows = [];
    const errors = [];
    const work = [];
    for (const repo of cfg.repos) {
      const [owner, name] = repo.name.split('/');
      try {
        for (const pr of await gh.listOpenPRs(owner, name)) {
          const [files, checks, reviews, comments] = await Promise.all([
            gh.getFiles(owner, name, pr.number),
            gh.listCheckRuns(owner, name, pr.head.sha),
            gh.listReviews(owner, name, pr.number),
            gh.listComments(owner, name, pr.number),
          ]);
          const sens = picomatch(repo.sensitiveGlobs || cfg.sensitiveGlobs, { dot: true });
          work.push({ repo, owner, name, pr, files, checks, reviews, comments,
            rank: files.some((f) => sens(f.filename)) ? 0 : 1 });
        }
      } catch (e) {
        errors.push(`${repo.name}: ${e.message}`);
      }
    }
    // Sensitive work first, then oldest first, so scarce reviews go where they matter.
    work.sort((a, b) => a.rank - b.rank || Date.parse(a.pr.created_at) - Date.parse(b.pr.created_at));

    // Count every review that already happened before spending any, so a review seen on the last PR
    // is not missed when the first one is allocated.
    for (const w of work) settle({ cfg, state, now, ...w });

    for (const w of work) {
      const d = decide({ cfg, state, now, ...w });
      const key = `${w.repo.name}#${w.pr.number}`;
      if (d.action === 'ask') {
        const entry = { key, sha: w.pr.head.sha, reviewer: d.reviewer, at: now, status: live ? 'requested' : 'done' };
        if (!live) entry.rehearsal = true;
        state.entries.push(entry);
        if (live) {
          // Written before the comment goes out: a crash here costs one review, never a loop of them.
          saveState(file, state);
          try {
            await gh.createComment(w.owner, w.name, w.pr.number, cfg.reviewers[d.reviewer].trigger);
          } catch (e) {
            // Only a clear refusal from GitHub (4xx) proves nothing was posted. After a dropped
            // connection the comment may be there, so it stays counted until an answer or the deadline.
            if (e.status >= 400 && e.status < 500) entry.status = 'failed';
            errors.push(`${key}: could not ask ${d.reviewer}: ${e.message}`);
          }
        }
      }
      if (live && d.action !== 'none') {
        const reviewed = d.action === 'done';
        const description = (reviewed ? `Reviewed by ${d.reviewedBy.join(' and ')}`
          : d.action === 'ask' ? `Not reviewed yet: asked ${d.reviewer}`
          : `Not reviewed yet: ${d.why}`).slice(0, 140);
        const seen = state.seen[key];
        if (seen.told !== description) {
          try {
            await gh.setStatus(w.owner, w.name, w.pr.head.sha,
              { context: STATUS_CONTEXT, state: reviewed ? 'success' : 'pending', description });
            seen.told = description;
          } catch (e) {
            errors.push(`${key}: could not set the status: ${e.message}`);
          }
        }
      }
      rows.push({ key, title: w.pr.title, url: w.pr.html_url, ...d });
    }

    state.entries = state.entries.filter((e) => now - e.at < 120 * DAY);
    for (const [k, v] of Object.entries(state.seen)) if (now - v.at > 120 * DAY) delete state.seen[k];
    saveState(file, state);
    const counts = Object.fromEntries(cfg.order.map((n) => [n, {
      ...usage(state, n, now), limits: cfg.reviewers[n].limits,
      coolingUntil: (state.cooldowns[n] || 0) > now ? new Date(state.cooldowns[n]).toISOString() : null,
    }]));
    return { live, at: new Date(now).toISOString(), rows, counts, errors };
  } finally {
    releaseLock(lock, token);
  }
}

const cell = (s) => String(s).replace(/[|\r\n<>]/g, ' ').slice(0, 160);
const LABEL = { ask: 'Asking', wait: 'Waiting', hold: 'Needs attention', done: 'Reviewed', none: 'No review needed' };

function formatDesk(r) {
  if (r.skipped) return `Review desk: ${r.skipped}.`;
  const L = [`# Review desk (${r.live ? 'live' : 'watch only, nothing was sent'})`, '', `_${r.at}_`, '',
    '| Reviewer | Last hour | Last 7 days | This month | Limits |', '| --- | --- | --- | --- | --- |'];
  for (const [n, c] of Object.entries(r.counts)) {
    const lim = Object.entries(c.limits).map(([w, m]) => `${m} per ${w}`).join(', ');
    L.push(`| ${n} | ${c.hour} | ${c.week} | ${c.month} | ${lim}${c.coolingUntil ? `, resting until ${c.coolingUntil}` : ''} |`);
  }
  L.push('', '| PR | Title | State | Why |', '| --- | --- | --- | --- |');
  for (const x of r.rows) {
    const label = x.action === 'ask' ? `${r.live ? 'Asked' : 'Would ask'} ${x.reviewer}` : LABEL[x.action];
    L.push(`| ${cell(x.key)} | ${cell(x.title)} | ${label} | ${cell(x.why)} |`);
  }
  if (!r.rows.length) L.push('| none | no open pull requests | | |');
  for (const e of r.errors) L.push('', `**Error:** ${cell(e)}`);
  return `${L.join('\n')}\n`;
}

function writeReport(dir, r) {
  if (r.skipped) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'review-desk.md'), formatDesk(r));
  fs.writeFileSync(path.join(dir, 'review-desk.json'), JSON.stringify(r, null, 2));
  logger.debug(`desk report written to ${dir}`);
}

module.exports = {
  loadDeskConfig, loadState, saveState, usage, readOutcome, decide, runDesk, formatDesk, writeReport,
  emptyState, STATUS_CONTEXT,
};
