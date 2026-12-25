/** desk.js — unit tests for the review desk. No network, no framework, fake clock. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadDeskConfig, loadState, saveState, usage, readOutcome, decide, runDesk, formatDesk, emptyState } = require('../src/engine/desk');

const NOW = Date.parse('2026-12-28T15:00:00Z');
const MIN = 60000;
const SHA = 'a'.repeat(40);
const tests = [];
const test = (n, f) => tests.push([n, f]);

const R = 'o/app';
const base = (over = {}) => loadDeskConfig({ repos: [R], ...over });
const mkPR = (o = {}) => ({ number: 1, title: 't', draft: false, created_at: '2026-12-28T10:00:00Z',
  html_url: 'u', head: { sha: SHA, repo: { full_name: R } }, ...o });
const FELIX_OK = { name: 'Felix verdict', status: 'completed', conclusion: 'success' };
const by = (login, o = {}) => ({ user: { login }, body: '', created_at: new Date(NOW).toISOString(), ...o });
function go(o = {}) {
  const cfg = o.cfg || base();
  const state = o.state || emptyState();
  if (!o.fresh && !state.seen[`${R}#1`]) state.seen[`${R}#1`] = { sha: SHA, at: NOW - (o.age || 20) * MIN };
  return { state, ...decide({ cfg, state, repo: o.repo || cfg.repos[0], pr: o.pr || mkPR(),
    files: o.files || [{ filename: 'src/a.js' }], checks: o.checks || [FELIX_OK],
    reviews: o.reviews || [], comments: o.comments || [], now: o.now || NOW }) };
}
const spent = (reviewer, n, agoMin) => Array.from({ length: n }, (_, i) => (
  { key: `o/x#${i}`, sha: 'z', reviewer, at: NOW - agoMin * MIN, status: 'done' }));

test('asks CodeRabbit first once Felix has passed', () => {
  const d = go(); assert.strictEqual(d.action, 'ask'); assert.strictEqual(d.reviewer, 'coderabbit');
});
test('a passing rate-limit check is not a review', () => {
  const d = go({ checks: [FELIX_OK, { name: 'Review rate limited', status: 'completed', conclusion: 'success' }] });
  assert.notStrictEqual(d.action, 'done');
});
test('a review of an older commit does not count', () => {
  const d = go({ reviews: [by('coderabbitai[bot]', { commit_id: 'b'.repeat(40), state: 'COMMENTED', submitted_at: '2026-12-28T11:00:00Z' })] });
  assert.strictEqual(d.action, 'ask');
});
test('someone else quoting a clean result does not count', () => {
  const d = go({ comments: [by('mallory', { body: `No actionable comments were generated ${SHA}` })] });
  assert.strictEqual(d.action, 'ask');
});
test('an unrequested CodeRabbit review is noticed and counted', () => {
  const d = go({ comments: [by('coderabbitai[bot]', { body: `No actionable comments were generated in the recent review. ${SHA}` })] });
  assert.strictEqual(d.action, 'done');
  assert.strictEqual(usage(d.state, 'coderabbit', NOW).hour, 1);
});
test('waits for Felix, then gives up after the grace period and says so', () => {
  assert.match(go({ checks: [] }).why, /waiting for Felix/);
  const late = go({ checks: [], age: 50 });
  assert.strictEqual(late.action, 'ask'); assert.match(late.why, /Felix never reported/);
});
test('spends nothing while a check is failing', () => {
  assert.strictEqual(go({ checks: [FELIX_OK, { name: 'ci', status: 'completed', conclusion: 'failure' }] }).action, 'hold');
});
test('docs, drafts and forks get no review', () => {
  assert.strictEqual(go({ files: [{ filename: 'docs/a.md' }] }).action, 'none');
  assert.strictEqual(go({ pr: mkPR({ draft: true }) }).action, 'none');
  assert.strictEqual(go({ pr: mkPR({ head: { sha: SHA, repo: { full_name: 'x/app' } } }) }).action, 'none');
});
test('code renamed into docs is still reviewed', () => {
  assert.strictEqual(go({ files: [{ filename: 'docs/a.md', previous_filename: 'src/pay.js' }] }).action, 'ask');
});
test('a new push restarts the settle timer', () => {
  assert.match(go({ fresh: true }).why, /settle/);
});
test('CodeRabbit used up: wait inside the hour, then fall back to Codex', () => {
  const s = () => ({ ...emptyState(), entries: spent('coderabbit', 4, 30) });
  assert.strictEqual(go({ state: s() }).action, 'wait');
  const d = go({ state: s(), age: 61 });
  assert.strictEqual(d.action, 'ask'); assert.strictEqual(d.reviewer, 'codex');
});
test('Codex used up too: Greptile. All used up: hold, never buy', () => {
  const e = [...spent('coderabbit', 28, 3000), ...spent('codex', 15, 3000)];
  assert.strictEqual(go({ state: { ...emptyState(), entries: e }, age: 61 }).reviewer, 'greptile');
  const all = go({ state: { ...emptyState(), entries: [...e, ...spent('greptile', 45, 3000)] }, age: 61 });
  assert.strictEqual(all.action, 'hold'); assert.match(all.why, /no free review left/);
});
test('a refusal rests that reviewer everywhere and moves to the next', () => {
  const state = emptyState();
  state.entries.push({ key: `${R}#1`, sha: SHA, reviewer: 'coderabbit', at: NOW - 5 * MIN, status: 'requested' });
  const d = go({ state, age: 70, comments: [by('coderabbitai[bot]', { body: '## Review limit reached' })] });
  assert.strictEqual(d.reviewer, 'codex');
  assert.ok(state.cooldowns.coderabbit > NOW);
  assert.strictEqual(usage(state, 'coderabbit', NOW).hour, 0, 'a refused request was not spent');
});
test('no answer: moves on after the deadline, not before', () => {
  const mk = (ago) => ({ ...emptyState(), entries: [{ key: `${R}#1`, sha: SHA, reviewer: 'coderabbit', at: NOW - ago * MIN, status: 'requested' }] });
  assert.strictEqual(go({ state: mk(20), age: 70 }).action, 'wait');
  assert.strictEqual(go({ state: mk(46), age: 70 }).reviewer, 'codex');
});
test('CodeRabbit saying "review triggered" is not a finished review', () => {
  const r = base().reviewers.coderabbit;
  assert.strictEqual(readOutcome(r, { sha: SHA, reviews: [], since: NOW - MIN, comments: [by('coderabbitai[bot]', { body: 'Review triggered.' })] }), null);
});
test('two requests per PR, then a person is needed', () => {
  const state = emptyState();
  for (const sha of ['b', 'c']) state.entries.push({ key: `${R}#1`, sha, reviewer: 'coderabbit', at: NOW - 300 * MIN, status: 'done' });
  const d = go({ state }); assert.strictEqual(d.action, 'hold'); assert.match(d.why, /needs a person/);
});
test('sensitive files need two different reviewers', () => {
  const cfg = base({ sensitiveGlobs: ['**/payroll/**'] });
  const files = [{ filename: 'src/payroll/tax.js' }];
  const reviews = [by('coderabbitai[bot]', { commit_id: SHA, state: 'COMMENTED', submitted_at: '2026-12-28T14:00:00Z' })];
  const d = go({ cfg, files, reviews });
  assert.strictEqual(d.action, 'ask'); assert.strictEqual(d.reviewer, 'codex');
});
test('a reviewer not allowed on a repo is never asked there', () => {
  const cfg = base({ repos: [{ name: R, reviewers: ['codex'] }] });
  assert.strictEqual(go({ cfg }).reviewer, 'codex');
});
test('config refuses a paid trigger and a missing limit', () => {
  assert.throws(() => base({ reviewers: { coderabbit: { trigger: '@coderabbitai review --use-credits' } } }), /never buys/);
  assert.throws(() => base({ reviewers: { codex: { limits: {} } } }), /needs a limit/);
});
test('a damaged ledger stops the desk instead of resetting the count', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-')), 'l.json');
  fs.writeFileSync(f, '{oops'); assert.throws(() => loadState(f), /damaged/);
});

function fakeGh(over = {}) {
  const sent = [];
  return { sent,
    listOpenPRs: async () => [mkPR()], getFiles: async () => [{ filename: 'src/a.js' }],
    listCheckRuns: async () => [FELIX_OK], listReviews: async () => [], listComments: async () => [],
    createComment: async (...a) => { sent.push(['comment', a[3]]); },
    setStatus: async (...a) => { sent.push(['status', a[3].state]); }, ...over };
}
const tmpState = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-')), 'ledger.json');
const settled = (f) => saveState(f, { ...emptyState(), seen: { [`${R}#1`]: { sha: SHA, at: NOW - 20 * MIN } } });

test('watch mode writes nothing to GitHub and leaves the live ledger alone', async () => {
  const f = tmpState(); settled(f.replace('.json', '.watch.json'));
  const gh = fakeGh();
  const r = await runDesk({ config: { repos: [R] }, stateFile: f, gh, now: NOW });
  assert.strictEqual(r.rows[0].action, 'ask'); assert.deepStrictEqual(gh.sent, []);
  assert.ok(!fs.existsSync(f)); assert.match(formatDesk(r), /Would ask coderabbit/);
});
test('watch mode does not rehearse a second reviewer on the next run', async () => {
  const f = tmpState(); settled(f.replace('.json', '.watch.json'));
  await runDesk({ config: { repos: [R] }, stateFile: f, gh: fakeGh(), now: NOW });
  const r = await runDesk({ config: { repos: [R] }, stateFile: f, gh: fakeGh(), now: NOW + 60 * MIN });
  assert.strictEqual(r.rows[0].action, 'done');
});
test('live mode asks once, even when run again', async () => {
  const f = tmpState(); settled(f); const gh = fakeGh();
  await runDesk({ config: { repos: [R] }, stateFile: f, gh, now: NOW, live: true });
  await runDesk({ config: { repos: [R] }, stateFile: f, gh, now: NOW + 10 * MIN, live: true });
  assert.deepStrictEqual(gh.sent.filter((s) => s[0] === 'comment'), [['comment', '@coderabbitai review']]);
  assert.ok(!gh.sent.some((s) => s[1] === 'success'), 'an unreviewed PR never gets a green status');
});
test('two PRs in one run share the hourly count', async () => {
  const f = tmpState();
  const prs = [1, 2, 3, 4, 5, 6].map((n) => mkPR({ number: n }));
  saveState(f, { ...emptyState(), seen: Object.fromEntries(prs.map((p) => [`${R}#${p.number}`, { sha: SHA, at: NOW - 20 * MIN }])) });
  const gh = fakeGh({ listOpenPRs: async () => prs });
  await runDesk({ config: { repos: [R] }, stateFile: f, gh, now: NOW, live: true });
  assert.strictEqual(gh.sent.filter((s) => s[0] === 'comment').length, 4);
});
test('a sensitive PR is held, not waved through, when only one reviewer is allowed', () => {
  const cfg = base({ repos: [{ name: R, reviewers: ['coderabbit'] }], sensitiveGlobs: ['**/payroll/**'] });
  const reviews = [by('coderabbitai[bot]', { commit_id: SHA, state: 'COMMENTED', submitted_at: '2026-12-28T14:00:00Z' })];
  const d = go({ cfg, reviews, files: [{ filename: 'src/payroll/tax.js' }] });
  assert.strictEqual(d.action, 'hold'); assert.match(d.why, /need 2 reviewers/);
});
test('Felix still running past its limit is flagged, never skipped', () => {
  const d = go({ age: 90, checks: [{ name: 'Felix verdict', status: 'in_progress', conclusion: null }] });
  assert.strictEqual(d.action, 'hold'); assert.match(d.why, /still running/);
});
test('a review seen on a later PR counts before an earlier PR is given one', async () => {
  const f = tmpState(); const NEW = 'c'.repeat(40);
  const prs = [mkPR(), mkPR({ number: 2, created_at: '2026-12-28T12:00:00Z', head: { sha: NEW, repo: { full_name: R } } })];
  saveState(f, { ...emptyState(), entries: spent('coderabbit', 3, 30), seen: { [`${R}#1`]: { sha: SHA, at: NOW - 20 * MIN } } });
  const gh = fakeGh({ listOpenPRs: async () => prs, listReviews: async (o, n, num) => (num === 2
    ? [by('coderabbitai[bot]', { commit_id: NEW, state: 'COMMENTED', submitted_at: new Date(NOW - 5 * MIN).toISOString() })] : []) });
  await runDesk({ config: { repos: [R] }, stateFile: f, gh, now: NOW, live: true });
  assert.ok(!gh.sent.some((s) => s[0] === 'comment'));
});
test('a dropped connection stays counted; a clear refusal does not', async () => {
  for (const [err, want] of [[new Error('socket hang up'), 1], [Object.assign(new Error('no'), { status: 404 }), 0]]) {
    const f = tmpState(); settled(f);
    const gh = fakeGh({ createComment: async () => { throw err; } });
    const r = await runDesk({ config: { repos: [R] }, stateFile: f, gh, now: NOW, live: true });
    assert.strictEqual(usage(loadState(f), 'coderabbit', NOW).hour, want); assert.strictEqual(r.errors.length, 1);
  }
});
test('a fresh lock blocks a second run; a dead one is replaced and released', async () => {
  const f = tmpState(); settled(f); const lock = `${f}.lock`;
  const go2 = () => runDesk({ config: { repos: [R] }, stateFile: f, gh: fakeGh(), now: NOW, live: true });
  fs.writeFileSync(lock, 'other');
  assert.ok((await go2()).skipped); assert.strictEqual(fs.readFileSync(lock, 'utf8'), 'other');
  fs.utimesSync(lock, new Date(0), new Date(0));
  assert.ok(!(await go2()).skipped); assert.ok(!fs.existsSync(lock));
});
test('desk writes throw on a 404 instead of reporting success', async () => {
  const { createGitHub } = require('../src/engine/github');
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ status: 404, ok: false, headers: { get: () => null } });
  try {
    const gh = createGitHub('t');
    await assert.rejects(gh.createComment('o', 'r', 1, 'x'), /404/);
    await assert.rejects(gh.setStatus('o', 'r', SHA, {}), /404/);
  } finally { globalThis.fetch = real; }
});
test('one unreadable repo is reported and does not stop the others', async () => {
  const f = tmpState(); settled(f);
  const gh = fakeGh({ listOpenPRs: async (o, n) => { if (n === 'gone') throw new Error('404'); return [mkPR()]; } });
  const r = await runDesk({ config: { repos: ['o/gone', R] }, stateFile: f, gh, now: NOW, live: true });
  assert.strictEqual(r.errors.length, 1); assert.strictEqual(r.rows.length, 1);
});

(async () => {
  let failed = 0;
  for (const [n, f] of tests) {
    try { await f(); console.log(`  ✓ ${n}`); } catch (e) { failed++; console.log(`  ✗ ${n}\n    ${e.message}`); }
  }
  console.log(`\ndesk: ${tests.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
