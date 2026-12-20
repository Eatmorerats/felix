/**
 * live-flows.js — end-to-end proof that R1(B) interaction flows actually drive a real app.
 *
 * test/run.js covers the GRADING (interpretFlow) offline. That is not the same as proving the
 * driver works: a flow engine whose clicks silently do nothing would pass every unit test and
 * verify nothing — exactly the failure mode Felix exists to catch. So this boots a real HTTP
 * server with a real form and drives it in a real browser.
 *
 * Playwright is an OPT-IN dependency, so this suite SKIPS cleanly (exit 0) when it isn't
 * installed, unless FELIX_REQUIRE_BROWSER=1, where a missing Playwright is a failure (CI sets it,
 * so a broken browser install cannot turn this job into a quiet green). Run it where a browser
 * exists:
 *
 *   npm run browser:install && FELIX_REQUIRE_BROWSER=1 node test/live-flows.js
 *
 * It also proves the two things the unit tests cannot: the browser works with the module lock
 * armed (as it is in a real run), and no process Felix starts here is handed Felix's secrets.
 */

const assert = require('assert');
const http = require('http');
const childProcess = require('child_process');

// Record the environment of EVERY process started from here on. This has to happen before drive.js
// is required, because drive.js takes `spawn` off child_process once, at load time.
const spawned = [];
const realSpawn = childProcess.spawn;
childProcess.spawn = function recordingSpawn(cmd, args, opts) {
  const o = (args && !Array.isArray(args) ? args : opts) || {};
  spawned.push({ cmd: String(cmd), env: o.env || process.env });
  return realSpawn.apply(this, arguments);
};

const FAKE_SECRET = 'live-test-secret-must-not-reach-a-child';
process.env.FELIX_FAKE_SECRET = FAKE_SECRET;
process.env.GITHUB_TOKEN = FAKE_SECRET;
// Set where a real run has it: in Felix's own environment, not in the sandbox's.
process.env.FELIX_FLOW_GOOD_PASSWORD = 'correct-horse';

const { buildDrivePlan, driveApp } = require('../src/engine/drive');
const { buildCleanEnv } = require('../src/engine/util/env');
const { preloadOptional, armModuleLock } = require('../src/engine/preload');

function hasPlaywright() {
  try { require('playwright'); return true; } catch (_) {}
  try { require('playwright-core'); return true; } catch (_) {}
  return false;
}

// Before hasPlaywright(): Playwright reads its browser folder once, when it first loads, and this is
// what points it at a browser installed by `npm run browser:install`.
preloadOptional();

if (!hasPlaywright()) {
  if (process.env.FELIX_REQUIRE_BROWSER === '1') {
    console.error('live-flows: FAILED — Playwright is not installed and FELIX_REQUIRE_BROWSER=1.');
    process.exit(1);
  }
  console.log('live-flows: SKIPPED — Playwright not installed (opt-in dependency).');
  process.exit(0);
}

// Same order as a real run: everything is warm, so refuse any first-time module load. If the
// browser needs a module Felix did not preload, it fails here instead of in somebody's CI.
armModuleLock();

// A tiny app with REAL behavior: the form only says "Welcome back" for the right password.
// That is the whole point — an HTTP probe and a page-load render both pass on this page no
// matter what you type, so only an interaction flow can tell the two outcomes apart.
const PAGE = `<!doctype html><html><body>
<h1>Sign in</h1>
<form id="f">
  <input id="email" name="email" />
  <input id="password" name="password" type="password" />
  <button id="go" type="submit">Sign in</button>
</form>
<div id="out"></div>
<script>
  document.getElementById('f').addEventListener('submit', function (e) {
    e.preventDefault();
    var pw = document.getElementById('password').value;
    document.getElementById('out').textContent =
      pw === 'correct-horse' ? 'Welcome back' : 'Invalid credentials';
  });
</script>
</body></html>`;

const PORT = 45731;
let failed = 0;
const checks = [];
function check(name, fn) { checks.push({ name, fn }); }

/** Run driveApp against the live server with the given flows, return all result rows. */
async function drive(flows, extra = {}) {
  const plan = buildDrivePlan({
    drive: {
      enabled: true,
      // The server is already up (we start it below), so the "start command" is a no-op that
      // exits immediately — driveApp only needs the readiness poll to succeed.
      startCommand: process.platform === 'win32' ? 'cmd /c exit 0' : 'true',
      port: PORT,
      routes: ['/'],
      ...extra,
      flows,
      flowOpts: { stepTimeoutMs: 3000, flowTimeoutMs: 20000, settleMs: 100 },
    },
  });
  const { results } = await driveApp({
    cwd: process.cwd(),
    // What a real run passes: the clean allowlist env, never process.env.
    env: buildCleanEnv(),
    plan,
  });
  return results;
}

check('a flow that drives the form to the SUCCESS path passes', async () => {
  const [r] = (await drive([{
    name: 'right password signs in',
    path: '/',
    steps: [
      { fill: '#email', value: 'test@example.com' },
      { fill: '#password', valueEnv: 'FELIX_FLOW_GOOD_PASSWORD' },
      { click: '#go' },
      { expectText: 'Welcome back' },
    ],
  }])).filter((x) => x.name.startsWith('flow:'));
  assert.strictEqual(r.status, 'pass', `expected pass, got ${r.status}: ${r.detail}`);
});

check('a flow whose assertion is genuinely false FAILS (the driver is not rubber-stamping)', async () => {
  const [r] = (await drive([{
    name: 'wrong password must not sign in',
    path: '/',
    steps: [
      { fill: '#password', value: 'wrong' },
      { click: '#go' },
      { expectText: 'Welcome back' },   // deliberately false — the app says "Invalid credentials"
    ],
  }])).filter((x) => x.name.startsWith('flow:'));
  assert.strictEqual(r.status, 'fail', `a false assertion must fail, got ${r.status}`);
  assert.strictEqual(r.hard, true);
  assert.match(r.detail, /step 3\/3/);
  assert.match(r.detail, /expectText/);
});

check('the negative case is really driven: wrong password shows Invalid credentials', async () => {
  const [r] = (await drive([{
    name: 'wrong password is rejected',
    path: '/',
    steps: [
      { fill: '#password', value: 'wrong' },
      { click: '#go' },
      { expectText: 'Invalid credentials' },
      { expectNoText: 'Welcome back' },
    ],
  }])).filter((x) => x.name.startsWith('flow:'));
  assert.strictEqual(r.status, 'pass', `expected pass, got ${r.status}: ${r.detail}`);
});

check('a missing selector fails with the step named, and never echoes the typed value', async () => {
  const [r] = (await drive([{
    name: 'typo in a selector',
    path: '/',
    steps: [{ fill: '#nonexistent-field', value: 'hunter2' }],
  }])).filter((x) => x.name.startsWith('flow:'));
  assert.strictEqual(r.status, 'fail');
  assert.match(r.detail, /step 1\/1/);
  assert.match(r.detail, /fill #nonexistent-field \*\*\*/);
  assert.ok(!r.detail.includes('hunter2'), 'the typed value leaked into the report');
});

check('an unset FELIX_FLOW_ var fails loudly instead of silently typing an empty string', async () => {
  const [r] = (await drive([{
    name: 'missing env',
    path: '/',
    steps: [{ fill: '#password', valueEnv: 'FELIX_FLOW_NOT_SET_ANYWHERE' }],
  }])).filter((x) => x.name.startsWith('flow:'));
  assert.strictEqual(r.status, 'fail');
  assert.match(r.detail, /FELIX_FLOW_NOT_SET_ANYWHERE is not set/);
});

check('page load: a working page passes, and a 200 with an empty body FAILS as a blank screen', async () => {
  const rows = await drive([], { routes: ['/', '/blank'], pageLoad: { enabled: true, settleMs: 100, navTimeoutMs: 5000 } });
  const ok = rows.find((r) => r.name === 'page /');
  const blank = rows.find((r) => r.name === 'page /blank');
  assert.ok(ok && blank, 'both routes must get a page row');
  assert.strictEqual(ok.status, 'pass', `expected pass, got ${ok.status}: ${ok.detail}`);
  assert.strictEqual(ok.kind, 'page');
  assert.strictEqual(ok.required, true);
  assert.strictEqual(blank.status, 'fail', `a blank page must fail, got ${blank.status}: ${blank.detail}`);
  assert.match(blank.detail, /blank screen/);
  // The plain HTTP probe says this page is fine, which is exactly why the browser check exists.
  assert.strictEqual(rows.find((r) => r.name === 'drive /blank').status, 'pass');
});

check('flows report kind and required, so a skipped one can never read as nothing', async () => {
  const [r] = (await drive([{ name: 'shape', path: '/', steps: [{ expectText: 'Sign in' }] }]))
    .filter((x) => x.name.startsWith('flow:'));
  assert.strictEqual(r.status, 'pass', `expected pass, got ${r.status}: ${r.detail}`);
  assert.strictEqual(r.kind, 'flow');
  assert.strictEqual(r.required, true);
});

check('no process started during this run was handed Felix\'s secrets', async () => {
  assert.strictEqual(process.env.FELIX_FAKE_SECRET, FAKE_SECRET, 'the control: Felix\'s own env DOES hold the secret');
  const browsers = spawned.filter((s) => /chrom|headless_shell/i.test(s.cmd));
  assert.ok(browsers.length >= 1, `no browser process was recorded (saw: ${spawned.map((s) => s.cmd).join(', ')})`);
  for (const s of spawned) {
    const dump = JSON.stringify(s.env);
    assert.ok(!dump.includes(FAKE_SECRET), `the secret reached ${s.cmd}`);
    assert.ok(!('FELIX_FLOW_GOOD_PASSWORD' in s.env), `the flow password reached ${s.cmd}`);
    assert.ok(!('GITHUB_TOKEN' in s.env), `GITHUB_TOKEN reached ${s.cmd}`);
    assert.ok(!('FELIX_FAKE_SECRET' in s.env), `FELIX_FAKE_SECRET reached ${s.cmd}`);
  }
  assert.ok(browsers.every((s) => s.env.PATH || s.env.Path), 'the clean env still carries PATH');
});

(async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(req.url === '/blank' ? '' : PAGE);
  });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  console.log(`live-flows: driving a real app on http://127.0.0.1:${PORT}\n`);

  for (const { name, fn } of checks) {
    try { await fn(); console.log(`  ✓ ${name}`); }
    catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
  }

  await new Promise((r) => server.close(r));
  console.log(`\n${checks.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
