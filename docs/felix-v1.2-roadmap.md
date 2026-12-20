# Felix v1.2 roadmap: less opinion, more proof

_Proposed 2026-12-19. V0 is built (see the README); V1 to V5 are not. The reasoning is in
[verification-research-2026-12.md](./verification-research-2026-12.md)._

**Goal:** for every acceptance criterion, show whether Felix *ran something* that proves it or whether
a model only *thinks* it is met.

Each item is written so it can be filed as a GitHub issue. The acceptance criteria are **drafts**: a
human signs them off before they become a spec Felix grades.

| # | Item | Priority | Size | Costs money per PR? |
| --- | --- | --- | --- | --- |
| V0 | Turn on app driving where it applies | 🔴 First | Small | No |
| V1 | Fail-first check | 🔴 First | Medium | No |
| V2 | Proof label per criterion, with screenshots | 🟡 Next | Medium | No |
| V3 | Judge commits first (experiment) | 🟡 Next | Small | Yes, small |
| V4 | Feature map per app | 🟢 Then | Medium | No |
| V5 | Scheduled explorer and mutation run | ⚪ Later | Large | Yes |

---

## V0: Turn on app driving where it applies

**Built, see README** ("Browser checks that did not run" and "The report card"). The notes below are the original proposal.

`drive` and `flows` are the closest thing Felix has to Lauren Tan's approach, and both are off by
default. A web app that has not opted in gets install, build, tests and a judge, and never has a page
opened.

**Catches:** blank pages, dead buttons, routes that return errors.

**Fix this first:** `action.yml` does not install Playwright or a browser, and neither do the example
workflows. With `drive` enabled in CI today, the HTTP checks run but page loads and flows **skip
softly**, and the verdict can still be VERIFIED. "Enabled" does not mean "ran".

Also, `drive` is read from the **base branch**, so a PR cannot add a flow that checks its own new feature.
That is the right security rule, but a flow then protects the *next* PR, not this one. V2 lets an author
name a test as proof in the meantime.

**Draft acceptance criteria**
- With page loads enabled, the Action installs a browser and the page check runs rather than skips.
- With `drive` enabled and no browser available, the comment says "app was not driven" in the summary.
- A PR that makes a declared route return 500 gets `NOT VERIFIED`.
- A PR that makes a declared route render an empty body gets `NOT VERIFIED`.

## V1: Fail-first check

Take the base branch, copy in only the PR's new or changed test files, and run them. Then compare with
the same tests on the PR.

| On old code | On the PR | Label |
| --- | --- | --- |
| Fails on an assertion | Passes | ✅ `proven`: the test detects this change |
| Passes | Passes | ⚠️ `not proven`: the test would pass without the change |
| Cannot load or compile | Passes | ❔ `inconclusive`: often just a new file that does not exist yet |
| Anything | Fails | ❌ already a hard failure today |

Start **advisory**. Refactors legitimately land on "not proven", so this must not block merges until we
know how often that happens. Felix already builds base and head worktrees for the dependency check
(`src/engine/deps.js`), which is a pattern to follow.

**Catches:** tests that assert nothing, test their own mocks, or were written to match the code.
**Does not catch:** a criterion nobody wrote a test for. That is V2.

**Draft acceptance criteria**
- A PR whose new test also passes on the base branch is labelled `not proven`, naming the file.
- A PR whose new test fails an assertion on base and passes on head is labelled `proven`.
- A base run that fails only because a module is missing is labelled `inconclusive`, never `proven`.
- The result does not change the verdict while the check is advisory.
- The base run gets the same secret-free environment and isolation mode as the existing test step.

## V2: Proof label per criterion, with screenshots

Replace one overall verdict as the headline with a line per criterion:

| Label | Meaning |
| --- | --- |
| ✅ `RAN` | A named test or flow exercised this, and it passed |
| 🧠 `JUDGED` | A model read the code and believes it. Nothing ran |
| ❌ `UNMET` | A check failed or the judge ruled against it |

The author names the test or flow for a criterion, for example `(proof: test/cache.test.js)`. Felix
confirms it exists, ran and passed. Because the author picks the proof, `RAN` should also show the V1
label beside it. A link to a weak test is then visible rather than trusted.

Flows should save a screenshot at each assertion, plus a Playwright trace on failure, as a **private
Actions artifact**. Screenshots can show personal data, so use seeded test accounts only and keep
artifacts for a short time.

**Draft acceptance criteria**
- Every criterion in the comment carries exactly one of the three labels.
- A criterion with no named proof is never labelled `RAN`.
- A named proof that does not exist or did not run is reported as such, and the criterion is not `RAN`.
- A failing flow uploads a screenshot and trace, and the comment links to them.
- Values typed in a flow stay redacted in the comment.

## V3: Judge commits first (experiment)

Two steps instead of one. First, show the judge the criteria and the file list but **not the diff**, and
have it write down what must be true and every place that could break it. Then show the diff and make it
answer its own list.

Felix can measure this, because the `subtle-cache` fixture and its 14.2% baseline already exist. Run
the modes side by side: current, `adversarial`, and commit-first. Probe with about 30 rolls each, then
run the full 598 on any mode worth keeping. The earlier full run was costed at roughly a dollar.

**Draft acceptance criteria**
- The report gives the false-pass rate and 95% upper bound for all three modes on the same fixture.
- The decisive fixture is re-run in the new mode, so a gain on subtle bugs cannot hide a new weakness.
- The default changes only if commit-first's upper bound is below the current 14.2% point estimate.
- The correct-code control is included, so "always says no" cannot win.

The last point needs a new fixture: the same diff with the bug **fixed**.

## V4: Feature map per app

Prototyped on 20 real PRs; results and limits are in
[feature-map-assessment-2026-12.md](./feature-map-assessment-2026-12.md). Two parts:

- **V4a, the list.** One short file per feature: how a user reaches it, what proves it worked, and its
  starting points in the code, including webhooks and scheduled jobs. Useful on its own, because it shows
  which features have no test.
- **V4b, the impact report.** Felix traces changed functions to features and labels each `DIRECT`,
  `SHARED`, `CORE` or `UNPLACED`. Advisory.

**Draft acceptance criteria**
- Each mapped feature has been driven once end to end, with evidence saved.
- Each file states an observable end state, not "it works".
- A PR changing one page's own code lists that feature as `DIRECT`.
- A PR changing code the map cannot trace lists it as `UNPLACED`, never as "no features affected".
- No check is skipped because of the map.
- A listed starting point that no longer exists fails the map check, naming it.

---

## V5: Scheduled explorer and mutation run

Both are useful and too slow or noisy to run on each PR, so run them nightly:

- **Explorer:** an agent uses the app from the feature map and reports problems. It proposes; it never
  merges. A finding needs a replayable command.
- **Mutation:** StrykerJS on recently changed files breaks the code on purpose and lists the breaks no
  test noticed.

Do not start this until V1 and V2 have run on real PRs.

---

## Not planned

- Auto-merge on a Felix verdict.
- Adding a third judge.
- Letting Felix fix code or tests.

## How we will know it worked

1. The share of criteria labelled `RAN` rather than `JUDGED`, per repo.
2. The false-pass rate on `subtle-cache`, against 14.2% today.
3. Bugs found after merge in PRs Felix marked `VERIFIED`, recorded with `felix outcome`.
