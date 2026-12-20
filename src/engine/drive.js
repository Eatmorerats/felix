/**
 * drive.js — R1: actually DRIVE the running app, not just build + test it.
 *
 * Felix's judge reads the diff + test output but never boots the app, so a
 * criterion that only fails when the app actually RUNS slips through: a page
 * that 500s, a route that 404s, a missing named-export or a broken lazy route
 * that survives `vite build` but crashes at runtime, a blank white screen.
 * Unit tests with mocks pass while the real thing is broken.
 *
 * This adds an opt-in "drive" step: boot the app's start command, wait for it to
 * answer, and probe declared routes for an acceptable HTTP status. A failed
 * drive is a HARD Tier 1 check → NOT VERIFIED. Opt-in per repo via
 * felix.config.json:
 *
 *   "drive": {
 *     "enabled": true,
 *     "startCommand": "npm run preview -- --port 4173",
 *     "url": "http://127.0.0.1",
 *     "port": 4173,
 *     "routes": ["/", "/login"],
 *     "readyTimeoutMs": 60000,
 *     "expectStatusBelow": 400
 *   }
 *
 * Default disabled, so non-web repos are completely unchanged. Slice 1 covered
 * boot + HTTP-status probing (dependency-free: Node's global fetch + spawn).
 *
 * Slice 2 adds an OPTIONAL headless page load (`drive.pageLoad`) to catch the
 * "200 but blank screen" class the HTTP probe can't see: a route answers 200 but a
 * missing named export / crashed lazy route / runtime error leaves an empty <div id=root>
 * and a white page. That needs a real browser, so it uses Playwright, and only when the
 * user opts in. If no browser is available the check does NOT silently pass: it comes back as a
 * required "did not run" row, and verdict.js refuses to call the PR VERIFIED while a configured
 * check never ran (cause configured_check_not_run). Turning a check on means it has to run.
 *
 * R1(B) adds interaction flows on top — clicking and asserting like a user, which catches the
 * "loads fine, does nothing" class both probes miss. Those live in flows.js; this module owns
 * the browser lifecycle and hands ONE chromium to both the page-load render and the flows.
 *
 * Following isolation.js: resolveDrive / buildDrivePlan / interpretProbe / interpretPageLoad
 * are pure and unit-tested; driveApp + loadPages are the thin live wrappers (boot / poll /
 * probe / render / kill), integration-tested in CI like sandbox.js.
 */

const { spawn } = require('child_process');
const { logger } = require('./util/logger');
const { joinUrl } = require('./util/url');
const { buildFlows, resolveFlowOpts, runFlows, pickFlowEnv } = require('./flows');
const { getPlaywrightChromium } = require('./preload');
const { buildCleanEnv } = require('./util/env');

const DEFAULT_DRIVE = {
  enabled: false,
  startCommand: '',            // how to boot the app (e.g. "npm run preview -- --port 4173")
  url: 'http://127.0.0.1',     // base URL the app serves on
  port: 4173,                  // port appended to url unless the url already has one
  routes: ['/'],               // paths to probe once the app is up
  readyTimeoutMs: 60000,       // how long to wait for the app to start answering
  probeTimeoutMs: 10000,       // per-route request timeout
  expectStatusBelow: 400,      // a route passes if its status is < this (2xx/3xx ok)
  flows: [],                   // R1(B): declarative interaction smoke (see flows.js)
};

// Slice 2: the optional headless page-load layered on top of the HTTP probe. The HTTP probe
// catches 404/500/no-boot; this catches a 200 that renders a blank screen or throws at
// runtime. Opt-in (pageLoad.enabled) and needs Playwright in felix/'s own node_modules.
const DEFAULT_PAGE_LOAD = {
  enabled: false,
  waitUntil: 'load',          // playwright nav lifecycle: 'load' | 'domcontentloaded' | 'networkidle'
  settleMs: 400,              // extra pause after load so SPA hydration can paint before we look
  minBodyChars: 1,            // blank-screen floor: fail if <body> renders fewer trimmed chars (0 disables)
  requireSelector: '',        // optional stronger assertion: this selector must exist after load
  failOnPageError: true,      // an uncaught exception is a real crash → hard fail (very low false-positive)
  failOnConsoleError: false,  // console.error is noisy → captured + reported, but not gated unless set
  navTimeoutMs: 20000,        // per-route navigation timeout
};

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * Refuse a page-load or flow setting Felix cannot understand. Pure, throws.
 *
 * Without this a typo reads as "off": `"pageLoad": true` spreads to nothing, the check vanishes,
 * and the PR is VERIFIED while the owner believes pages are being opened. Same choice as an
 * unknown isolation key: a setting that looks on and is not must stop the run. Only page loads and
 * flows are policed, and only when drive is on, so a repo that uses neither is never affected.
 */
function assertBrowserConfig(d) {
  if (!d.enabled) return;
  const bad = (msg) => { throw new Error(`felix.config.json drive: ${msg} Refusing to run: the check would be silently off.`); };
  for (const key of Object.keys(d)) {
    const flat = key.toLowerCase().replace(/[^a-z]/g, '');
    if (['pageload', 'pageloads'].includes(flat) && key !== 'pageLoad') bad(`unknown key "${key}", did you mean "pageLoad"?`);
    if (['flow', 'flows'].includes(flat) && key !== 'flows') bad(`unknown key "${key}", did you mean "flows"?`);
  }
  if (d.flows !== undefined && !Array.isArray(d.flows)) bad('"flows" must be a list.');
  if (d.pageLoad === undefined) return;
  if (!isPlainObject(d.pageLoad)) bad('"pageLoad" must be an object such as { "enabled": true }.');
  const unknown = Object.keys(d.pageLoad).filter((k) => !k.startsWith('$') && !(k in DEFAULT_PAGE_LOAD));
  if (unknown.length) bad(`unknown pageLoad key(s): ${unknown.map((k) => `"${k}"`).join(', ')}.`);
  if (d.pageLoad.enabled !== undefined && typeof d.pageLoad.enabled !== 'boolean') bad('"pageLoad.enabled" must be true or false.');
  if (d.pageLoad.enabled && d.routes !== undefined && !Array.isArray(d.routes)) bad('"routes" must be a list.');
}

/** Normalize the drive config, filling defaults. Throws on an unreadable browser setting. Pure. */
function resolveDrive(config = {}) {
  assertBrowserConfig(config.drive || {});
  const d = { ...DEFAULT_DRIVE, ...(config.drive || {}) };
  if (!Array.isArray(d.routes) || d.routes.length === 0) d.routes = ['/'];
  d.pageLoad = { ...DEFAULT_PAGE_LOAD, ...(d.pageLoad || {}) };
  d.flowOpts = resolveFlowOpts(d);
  if (!Array.isArray(d.flows)) d.flows = [];
  return d;
}

/**
 * Build the concrete drive plan from config, or null if driving is off / has no
 * start command (in which case the caller skips the whole step). Pure.
 * @returns {null | {startCommand, readyUrl, readyTimeoutMs, probeTimeoutMs,
 *   expectStatusBelow, routes: Array<{path, url}>}}
 */
function buildDrivePlan(config = {}) {
  const d = resolveDrive(config);
  if (!d.enabled) return null;
  if (!d.startCommand || !d.startCommand.trim()) return null;
  const routes = d.routes.map((path) => ({ path, url: joinUrl(d.url, d.port, path) }));
  return {
    startCommand: d.startCommand,
    readyUrl: joinUrl(d.url, d.port, routes[0].path),
    readyTimeoutMs: d.readyTimeoutMs,
    probeTimeoutMs: d.probeTimeoutMs,
    expectStatusBelow: d.expectStatusBelow,
    routes,
    pageLoad: d.pageLoad,   // resolved page-load opts; pageLoad.enabled gates the browser step
    flows: buildFlows(d),   // R1(B): validated interaction flows (invalid ones ride along to fail loud)
    flowOpts: d.flowOpts,
  };
}

/**
 * Turn one route's probe outcome into a Tier-1-style check result. Pure.
 * @param {{path, url}} route
 * @param {{status?:number, error?:string}} res  fetch outcome
 * @param {number} expectStatusBelow
 */
function interpretProbe(route, res, expectStatusBelow = 400) {
  const base = { name: `drive ${route.path}`, tier: 1, hard: true, kind: 'route' };
  if (res && typeof res.status === 'number') {
    const pass = res.status < expectStatusBelow;
    return {
      ...base,
      status: pass ? 'pass' : 'fail',
      detail: `HTTP ${res.status} at ${route.url}${pass ? '' : ` (expected < ${expectStatusBelow})`}`,
      output: '',
    };
  }
  return {
    ...base,
    status: 'fail',
    detail: `no response from ${route.url}${res && res.error ? ` — ${res.error}` : ''}`,
    output: String((res && res.error) || ''),
  };
}

/**
 * Turn one route's headless page-load observation into a Tier-1-style check. Pure.
 *
 * A blank screen, an uncaught page error, or a nav failure is a HARD fail — the exact
 * class HTTP-probing misses. If the browser could not launch at all the check did not run: a
 * `skip` row marked `required`, which verdict.js will not let reach VERIFIED. Every page row
 * carries `required` so "configured but never ran" can be told apart from "never configured".
 *
 * @param {{path:string, url:string}} route
 * @param {{launched:boolean, launchError?:string, navigated?:boolean, navError?:string,
 *   status?:number|null, bodyChars?:number, consoleErrors?:string[], pageErrors?:string[],
 *   selectorFound?:boolean|null}} obs   what the live render observed
 * @param {object} opts  resolved pageLoad options (see DEFAULT_PAGE_LOAD)
 */
function interpretPageLoad(route, obs, opts = DEFAULT_PAGE_LOAD) {
  const base = { name: `page ${route.path}`, tier: 1, hard: true, kind: 'page', required: true };

  // Browser unavailable → the check did not run. Not a fail (it is not the PR's code that broke),
  // but not a pass either: `required` is what keeps the verdict from reading it as nothing.
  if (!obs || !obs.launched) {
    return {
      ...base, status: 'skip',
      detail: `did not run: ${(obs && obs.launchError) || 'browser unavailable'}`,
      output: '',
    };
  }

  const consoleErrors = obs.consoleErrors || [];
  const pageErrors = obs.pageErrors || [];

  // The app was up (HTTP probe passed) but the real browser couldn't load the route.
  if (obs.navigated === false) {
    return {
      ...base, status: 'fail',
      detail: `${route.url} — page did not load: ${obs.navError || 'navigation failed'}`,
      output: [obs.navError, ...pageErrors].filter(Boolean).join('\n'),
    };
  }

  const problems = [];
  if (opts.failOnPageError && pageErrors.length) {
    problems.push(`uncaught page error: ${pageErrors[0]}`);
  }
  if (typeof obs.bodyChars === 'number' && obs.bodyChars < opts.minBodyChars) {
    problems.push(`blank screen — <body> rendered ${obs.bodyChars} char(s) (min ${opts.minBodyChars})`);
  }
  if (opts.requireSelector && obs.selectorFound === false) {
    problems.push(`required selector "${opts.requireSelector}" not found`);
  }
  if (opts.failOnConsoleError && consoleErrors.length) {
    problems.push(`${consoleErrors.length} console error(s): ${consoleErrors[0]}`);
  }

  if (problems.length) {
    return {
      ...base, status: 'fail',
      detail: `${route.url} — ${problems.join('; ')}`,
      output: [...pageErrors, ...consoleErrors].join('\n'),
    };
  }

  // Passed. Surface (but don't gate on) console errors so a noisy-but-working page is visible.
  const note = consoleErrors.length ? ` (${consoleErrors.length} console error(s), not gated)` : '';
  return {
    ...base, status: 'pass',
    detail: `${route.url} rendered ${obs.bodyChars} char(s)${note}`,
    output: '',
  };
}

/** fetch a URL with a hard per-request timeout; never throws. */
async function probe(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, redirect: 'manual' });
    return { status: r.status };
  } catch (e) {
    return { error: e.name === 'AbortError' ? `timed out after ${timeoutMs}ms` : e.message };
  } finally {
    clearTimeout(timer);
  }
}

/** Poll readyUrl until it answers (any HTTP status) or the deadline passes. */
async function waitForReady(readyUrl, deadlineMs, probeTimeoutMs) {
  const start = Date.now();
  const step = 1000;
  while (Date.now() - start < deadlineMs) {
    const r = await probe(readyUrl, probeTimeoutMs);
    if (typeof r.status === 'number') return true;
    await new Promise((res) => setTimeout(res, step));
  }
  return false;
}

/**
 * Playwright's chromium, or null if it isn't installed (opt-in dep).
 *
 * Deliberately NOT a lazy require. This is called from driveApp, i.e. after Tier 1 has
 * already run untrusted PR code, and `playwright` is not a declared dependency — so the
 * resolution walk reaches directories that untrusted step can write, and a planted
 * `playwright/index.js` would execute IN THIS PROCESS, holding every secret (S2). The
 * module is preloaded at startup instead; here we only read the cached handle.
 */
function loadChromium() {
  return getPlaywrightChromium();
}

/**
 * Render a single route in a fresh browser context and collect the observation. Never throws
 * — any failure becomes a structured obs the pure interpreter can grade.
 */
async function renderOne(browser, route, opts) {
  const consoleErrors = [];
  const pageErrors = [];
  let context;
  try {
    context = await browser.newContext();
    const page = await context.newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => pageErrors.push((err && err.message) || String(err)));

    let status = null;
    try {
      const resp = await page.goto(route.url, { waitUntil: opts.waitUntil, timeout: opts.navTimeoutMs });
      status = resp ? resp.status() : null;
    } catch (e) {
      return { launched: true, navigated: false, navError: e.message, consoleErrors, pageErrors };
    }

    // Give an SPA a moment to hydrate/paint before we judge "blank".
    if (opts.settleMs) await new Promise((r) => setTimeout(r, opts.settleMs));

    const bodyChars = await page
      .evaluate(() => (document.body ? document.body.innerText.trim().length : 0))
      .catch(() => 0);

    let selectorFound = null;
    if (opts.requireSelector) {
      selectorFound = (await page.$(opts.requireSelector).catch(() => null)) !== null;
    }
    return { launched: true, navigated: true, status, bodyChars, consoleErrors, pageErrors, selectorFound };
  } catch (e) {
    return { launched: true, navigated: false, navError: e.message, consoleErrors, pageErrors };
  } finally {
    try { if (context) await context.close(); } catch (_) { /* already gone */ }
  }
}

/**
 * Headless page-load probe (slice 2). Boots a real browser against the ALREADY-running app and
 * renders each route, catching the "200 but blank screen" / uncaught-crash class the HTTP probe
 * can't see. Never throws. Opt-in via plan.pageLoad.enabled; if Playwright isn't installed every
 * route comes back as a required "did not run" row with an install hint. Live-only (needs a browser)
 * → exercised in CI, not the offline unit suite; the grading in interpretPageLoad is what the unit tests cover.
 * @returns {Promise<object[]>} Tier-1-style results, one per route
 */
async function loadPages({ plan, browser, skipReason }) {
  const opts = (plan && plan.pageLoad) || DEFAULT_PAGE_LOAD;
  if (!opts.enabled) return [];

  // Back-compat: when called without an injected browser, launch one and own its lifecycle.
  // driveApp injects one so the page-load render and the flows share a single launch.
  let own = null;
  if (browser === undefined) {
    const l = await launchBrowser();
    browser = l.browser;
    skipReason = l.skipReason;
    own = l.browser;
  }
  if (!browser) {
    const why = skipReason || 'browser unavailable';
    return plan.routes.map((route) => interpretPageLoad(route, { launched: false, launchError: why }, opts));
  }

  const results = [];
  try {
    for (const route of plan.routes) {
      results.push(interpretPageLoad(route, await renderOne(browser, route, opts), opts));
    }
  } finally {
    if (own) { try { await own.close(); } catch (_) { /* already gone */ } }
  }
  return results;
}

/**
 * Launch one headless chromium, shared by the page-load probe and the interaction flows.
 * Never throws — a missing or broken Playwright comes back as a skipReason that the graders
 * turn into required "did not run" rows (see interpretPageLoad), which block VERIFIED.
 *
 * `env` is what the browser process is started with. Playwright's own default is process.env,
 * which in CI holds Felix's GitHub token and judge keys, and the browser renders pages the PR
 * controls. So the default is the clean allowlist env, never process.env. `chromium` is a test
 * seam so the launch options can be inspected without a real browser.
 * @returns {Promise<{browser: object|null, skipReason: string}>}
 */
async function launchBrowser({ env, chromium } = {}) {
  chromium = chromium || loadChromium();
  if (!chromium) {
    return {
      browser: null,
      skipReason: 'Playwright not installed — run `npm run browser:install` in felix/',
    };
  }
  try {
    return { browser: await chromium.launch({ args: ['--no-sandbox'], env: env || buildCleanEnv() }), skipReason: '' };
  } catch (e) {
    // Playwright's message is a multi-line block that includes the browser's own stderr. One line
    // is enough to diagnose it, and keeps it from breaking out of the list it is printed in.
    const why = String((e && e.message) || e).split('\n')[0].trim().slice(0, 200);
    return { browser: null, skipReason: `browser launch failed — ${why} (try \`npm run browser:install\`)` };
  }
}

/**
 * Live wrapper: boot the app, wait for it to answer, probe each route, kill it.
 * Returns Tier-1-style check results. Never throws — a boot failure becomes a
 * hard-fail check so the verdict can react. driveApp is intentionally NOT part
 * of the offline unit suite (it needs a real server); it is exercised in CI.
 *
 * @returns {Promise<{results: object[], booted: boolean}>}
 */
async function driveApp({ cwd, env, plan }) {
  if (!plan) return { results: [], booted: false };
  const child = spawn(plan.startCommand, {
    cwd, env, shell: true,
    detached: process.platform !== 'win32', // own process group so we can kill the tree
    stdio: 'ignore',
  });
  const kill = () => {
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch (_) { /* already gone */ }
  };

  try {
    logger.step('T1', `drive: booting "${plan.startCommand}" → ${plan.readyUrl}`);
    const booted = await waitForReady(plan.readyUrl, plan.readyTimeoutMs, plan.probeTimeoutMs);
    if (!booted) {
      return {
        booted: false,
        results: [{
          name: 'drive boot', tier: 1, hard: true, kind: 'boot', status: 'fail',
          detail: `app did not answer ${plan.readyUrl} within ${plan.readyTimeoutMs}ms`, output: '',
        }],
      };
    }
    const results = [];
    for (const route of plan.routes) {
      const res = await probe(route.url, plan.probeTimeoutMs);
      results.push(interpretProbe(route, res, plan.expectStatusBelow));
    }
    // Slice 2 + R1(B): opt-in browser work on top of the HTTP probe. ONE chromium launch is
    // shared by the page-load render (blank-screen / crash class) and the interaction flows
    // (the-button-does-nothing class) — launching per step would double the CI cost.
    const wantsPageLoad = Boolean(plan.pageLoad && plan.pageLoad.enabled);
    const wantsFlows = Boolean(plan.flows && plan.flows.length);
    if (wantsPageLoad || wantsFlows) {
      const { browser, skipReason } = await launchBrowser({ env });
      try {
        if (wantsPageLoad) {
          logger.step('T1', `drive: headless page-load on ${plan.routes.length} route(s)`);
          results.push(...await loadPages({ plan, browser, skipReason }));
        }
        if (wantsFlows) {
          logger.step('T1', `drive: ${plan.flows.length} interaction flow(s)`);
          // The stored test values go to the flow driver only: never to the app, never to the browser.
          results.push(...await runFlows({
            browser, skipReason, flows: plan.flows, opts: plan.flowOpts,
            env: { ...env, ...pickFlowEnv(process.env) },
          }));
        }
      } finally {
        if (browser) { try { await browser.close(); } catch (_) { /* already gone */ } }
      }
    }
    return { results, booted: true };
  } finally {
    kill();
  }
}

/**
 * Does this config ask for a real browser? Deliberately ignores startCommand: the question is
 * what the repo CONFIGURED, not whether the plan could be built. Pure.
 */
function wantsBrowser(config = {}) {
  const d = resolveDrive(config);
  return Boolean(d.enabled && (d.pageLoad.enabled || d.flows.length));
}

/**
 * Make sure every configured page load and flow has a row, so "configured but never ran" can
 * not look the same as "never configured". Pure.
 *
 * Reads resolveDrive, not buildDrivePlan: the plan is null when startCommand is missing, which is
 * exactly the case that has to be reported. Rows are matched by name WITH COUNTS, because two
 * flows may share a name and one row must not cover both.
 */
function completeDriveRows(config, results) {
  const rows = Array.isArray(results) ? results : [];
  const d = resolveDrive(config || {});
  if (!d.enabled) return rows;

  const wanted = [];
  if (d.pageLoad.enabled) {
    for (const path of d.routes) wanted.push({ name: `page ${path}`, kind: 'page' });
  }
  for (const flow of buildFlows(d)) wanted.push({ name: `flow: ${flow.name}`, kind: 'flow' });

  const have = new Map();
  for (const r of rows) have.set(r.name, (have.get(r.name) || 0) + 1);

  let reason = 'no result was recorded';
  if (!d.startCommand || !String(d.startCommand).trim()) reason = 'drive.startCommand is not set';
  else if (rows.some((r) => r.name === 'drive boot' && r.status === 'fail')) reason = 'the app did not start';
  else if (rows.some((r) => r.name === 'install' && r.status === 'fail')) reason = 'install failed';

  const extra = [];
  for (const w of wanted) {
    const n = have.get(w.name) || 0;
    if (n > 0) { have.set(w.name, n - 1); continue; }
    extra.push({
      name: w.name, tier: 1, hard: true, kind: w.kind, required: true, status: 'skip',
      detail: `did not run: ${reason}`, output: '',
    });
  }
  return extra.length ? [...rows, ...extra] : rows;
}

module.exports = {
  DEFAULT_DRIVE, DEFAULT_PAGE_LOAD, resolveDrive, buildDrivePlan,
  interpretProbe, interpretPageLoad, joinUrl, driveApp, loadPages, launchBrowser, loadChromium,
  wantsBrowser, completeDriveRows, assertBrowserConfig,
};
