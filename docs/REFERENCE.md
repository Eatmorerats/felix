# Felix reference

The full manual: every setting, every measurement and every known gap. New here? Start with the [front page](../README.md).

**Repo-agnostic, behavioral PR verification.** Felix builds and *runs* a pull
request's code in a sandbox, then verifies it against a human-authored spec.
It runs **parallel to CodeRabbit** — CodeRabbit reasons over the diff text;
Felix executes the code and asks *"does the running result satisfy what a human
asked for?"*

## Read this before you wire Felix into your repo

**Felix is a second reviewer, not a gate.** Everything below is measured, not modelled, and the
honest version is more useful to you than a pitch.

- ⚠️ **The judge misses subtle defects about 1 time in 7.** On a frozen fixture whose defect spans
  two hunks — each hunk individually correct, the bug living in the relationship between them —
  598 rolls through a solo OpenAI seat at temperature 0 returned **85 false greens: 14.2%, exact
  95% bound ≤ 16.78%.** A `VERIFIED` from Felix is real evidence; it is **not** permission to skip
  a human read. [Full result and what it does to the safety cap.](#the-subtle-class-measured--2026-08-14-the-cap-was-never-the-control-here)
- ✅ **What it is genuinely good at:** running your code. Tier 1 — install, build, test, secrets
  scan — is deterministic and does not involve a model at all. On a decisively-unmet criterion the
  judge was **0 false greens in 600 rolls** (≤ 0.498%). It is the obvious defects and the "did this
  actually build and pass" question where Felix earns its place.
- 📋 **It is only as good as your acceptance criteria.** Felix grades a human-written checklist in
  the PR description. Vague criteria produce meaningless verdicts, and a PR with none gets
  `INSUFFICIENT EVIDENCE` — by design, `no_spec` is terminal and cannot be retried into a pass.
  Writing falsifiable criteria *before* the code is most of the value here; the verifier is the
  cheap part.
- 💵 **You pay for the judge.** Your own `OPENAI_API_KEY` (or `GEMINI_API_KEY`), billed to you, on
  every non-draft PR. Small diffs are cents; large ones chunk and cost more.
- 🔧 **Auto-detection covers node/ts, python, go, rust.** Anything else needs a
  `felix.config.json`. Felix **refuses** rather than guessing a test runner — a runner that finds
  no tests exits 0 and reports a FALSE PASS. The refusal is correct behaviour, not a broken tool.
- 📌 **Pin a tag, not `@main`.** `@main` means your CI changes whenever this repo does.

## Verdicts

| Verdict | Meaning |
| --- | --- |
| ✅ `VERIFIED` | All hard Tier 1 checks pass **and** every mapped criterion is met. |
| ❌ `NOT VERIFIED` | A hard check failed, the judge found a criterion unmet, the acceptance criteria are too large to grade ([see below](#the-acceptance-criteria-are-capped)), or a page load or click-through the repo turned on never ran ([see below](#browser-checks-that-did-not-run)). |
| ⚠️ `INSUFFICIENT EVIDENCE` | No spec found, install/build broke, or the judge was unavailable. |
| ⏭️ `SKIPPED` | Only non-behavioral files changed (docs, lockfiles, images). |

### The report card

The PR comment opens with three labelled lines, above any table, in plain English. They separate
what Felix **ran and saw work** from what is **only an AI's opinion**, and say what was **not
checked**. A criterion that only the judge graded is counted under the opinion line and never under
"proven by running". Every state carries a word as well as an icon, so it reads the same without
colour.

```
## Felix — ❌ **NOT VERIFIED** · ⚠️ 1 configured check did not run

**In plain English**

- ✅ **Proven by running:** the dependencies installed; the build succeeded; the project's own tests passed; 1 route answered correctly (`/`).
- 🧠 **Only an AI's opinion:** an AI read the code and believes criteria 1 and 2 are met, and that criterion 3 is NOT met. Nothing was run to prove any single criterion.
- ⚠️ **Not checked:** page `/` was not opened in a browser (the browser did not start).
```

None of that text comes from the pull request. It is a fixed vocabulary plus counts, criterion
numbers (the criteria table below it is numbered to match), and the route paths and flow names
from the **base** branch's config, scrubbed and set in code. Criterion text, file names, test
output and the judge's own words only appear further down, in the detail sections.

### Where the time went, and how many tests ran

Under those three lines the comment adds two facts, when it has them. Both are **information only**:
neither changes the verdict, the required-to-pass list, the merge gate or what the AI judge is told.

```
- ⏱️ **Where the time went:** 3 min 53 s in total. Slowest: the project's own tests, 2 min 57 s (76%).
- 🔢 **Tests run:** 1,240 ran, 5 skipped. No fewer than the 1,238 in pull request number 120, the last one merged with a count.
```

The first line is the whole run and its slowest step. The second is the total your test command
printed. A passing run stays green when tests are deleted or switched off, so if fewer ran than in
the higher of the last pull request merged into the same base branch (its final run) and this pull
request's own earlier passing runs, the line becomes a flag:

```
- ⚠️ **Fewer tests ran:** 1,180 now (65 skipped), 1,240 in pull request number 120, the last one merged with a count. That is 60 fewer. Someone should confirm they were meant to go.
```

- Counting works for **vitest, jest and pytest**. Any other test command reads "not counted".
- The number is printed by the code being checked, so this catches accidents, not a determined cheat.
- A run whose tests did not pass is never compared: the failure is already reported.
- A passing run that counted **0 tests** is always flagged, even with nothing to compare it with.
- When earlier runs could not be read, the line says "Not compared". It never calls that a first run.
- Work pushed straight to the base branch has no Felix run, so the comparison can lag until the next
  merge. A command that runs the suite twice counts it twice.
- Comparing needs the verdict store. Pre-flight has none, so it counts but never compares.
- There is **no database change** to make. The count is stored inside the check results Felix already saves.

## Pipeline

1. **Resolve PR** — metadata, changed files, diff, head/base SHA (`github.js`).
2. **Learn/load config** — `felix.config.json`, or **auto-detect** the project
   type from its manifests (`config.js`). This is what makes Felix agnostic:
   drop it on a new repo and it figures out install/test/build itself.
3. **Triage** — all-`skipGlobs` PRs short-circuit to `SKIPPED`.
4. **Spec** — extract acceptance criteria from the PR body + linked issues, map
   each to changed files (`spec.js`).
5. **Sandbox** — `git worktree` the PR head into a disposable, secret-free dir (`sandbox.js`).
6. **Tier 1** — install → build/smoke → test → targeted re-run → secrets scan (`tier1.js`).
   Opt-in: also **boot and drive the app** — HTTP-probe declared routes, a headless
   page-load that catches "200 but blank screen", and **interaction flows** that click and
   assert like a user — see [Driving the app](#driving-the-app-opt-in) and
   [Interaction flows](#interaction-flows-opt-in). Opt-in **CRAP** flags changed functions
   that are complex *and* under-tested — see [CRAP](#crap--complex-and-under-tested-changed-functions-opt-in).
   Last of all, when a PR edits existing tests Felix also runs [the old ones](#old-tests-did-the-change-only-pass-because-the-tests-changed),
   and it can [plant small bugs](#planted-bugs-would-the-tests-notice-opt-in) to see if the tests notice.
7. **Tier 3 judge** — a **cross-family** LLM (OpenAI **or** Google Gemini — pick
   the vendor with `FELIX_JUDGE_FAMILY`) rules each criterion met/unmet. Felix
   **refuses to run with an Anthropic judge** so the code generator never grades
   its own output (`judge.js`). Opt-in **adversarial**
   mode (`FELIX_JUDGE_ADVERSARIAL=true`, or `judge.adversarial` in config) makes
   the judge argue the strongest reason each criterion is *not* met before
   deciding — a refute-first pass that cuts over-eager "met" verdicts.
   Large PRs are **split across several calls** and merged — see
   [Large PRs and rate limits](#large-prs-and-rate-limits).
8. **Compose verdict** — deterministic decision table (`verdict.js`).
9. **Log + report** — best-effort `felix_verdicts` row + an idempotent PR
   comment (`comment.js`, `log.js`).

**Tiers:** **Tier 1** = hard deterministic checks that gate the verdict (install/build/test/
drive/secrets). **Tier 2** = soft *static* signals (lint, typecheck) — emitted as advisory
rows within the Tier 1 results, never gating on their own. **Tier 3** = the cross-family LLM
judge. (There is no separate `tier2` module; the split is by `hard` flag, not by file.)

## Architecture at a glance

One PR flows top-to-bottom through `src/engine/`. Each module owns one job — Felix is
opinionated about keeping the dependencies between them small (it verifies that property on
other people's PRs, so it holds itself to it):

| Module | Responsibility |
| --- | --- |
| `index.js` | **Orchestrator** — runs the 9-step pipeline above for one PR |
| `github.js` | Minimal GitHub REST client — PR metadata, changed files, diff, head/base SHA, the comment |
| `config.js` | Load the per-repo `felix.config.json`, or **auto-learn** the project type from its manifests |
| `spec.js` | Find the *human* spec (PR body + linked issues) and turn it into checkable criteria |
| `sandbox.js` | Check out the PR head into a disposable, secret-free `git worktree` |
| `isolation.js` | Stronger sandbox isolation for untrusted PR commands (later phase) |
| `tier1.js` | The deterministic, non-LLM checks against the running code (install / build / test / secrets) |
| `old-tests.js` / `planted-bugs.js` | Run the tests again with the old test files, or with a small bug planted (`after-tests.js` joins them up, `rerun.js` is what they share) |
| `swap.js` | Change a sandbox file for a moment and put it back, never writing through a link |
| `drive.js` | Boot and **drive** the running app — HTTP-probe routes + a headless page-load render |
| `flows.js` | Drive the app like a **user** — named click-and-assert interaction flows |
| `gating.js` | Turn advisory results into an authoritative gate (later phase) |
| `judge.js` | The **Tier 3 cross-family LLM judge** — rules each criterion met/unmet |
| `budget.js` | Size the judge prompt against the account's rate limit; split a large diff into paced passes |
| `verdict.js` | Combine triage + Tier 1 + Tier 3 into one verdict via a deterministic decision table |
| `comment.js` | Render the verdict as a compact, idempotent markdown PR comment |
| `log.js` | Best-effort write of one `felix_verdicts` row to Supabase (never blocks a verdict) |
| `calibration.js` / `outcomes.js` | Turn logged verdicts + real post-merge outcomes into precision/recall metrics |

## Run it by hand (Phase 1)

```bash
cp .env.example .env   # fill in GITHUB_TOKEN, OPENAI_API_KEY, …
npm install

# dry-run (default): compute + print, never comment
node bin/felix.js owner/repo#42 --repo-path /path/to/clone

# post/update the verdict comment
node bin/felix.js owner/repo#42 --post --repo-path /path/to/clone
```

Exit codes: `0` VERIFIED/SKIPPED · `1` NOT VERIFIED · `2` INSUFFICIENT EVIDENCE · `3` error.

## Pre-flight: run Felix before the PR exists

`felix preflight` verifies your **working tree** — uncommitted and untracked changes included —
against a local criteria file. It is meant for the loop an agent runs *before* opening a PR, so
that CI's single independent verdict is spent once, on finished work.

```bash
# write the acceptance criteria you intend to put in the PR description
mkdir -p .felix && $EDITOR .felix/preflight-criteria.md

# Tier 1 only — free, no API calls. This is the loop you want 90% of the time.
node bin/felix.js preflight

# also grade the criteria with the cross-family judge (costs money)
node bin/felix.js preflight --judge

# machine-readable, for a loop driver
node bin/felix.js preflight --json
```

Exit codes match the PR path (`0` clean · `1` NOT VERIFIED · `2` INSUFFICIENT · `3` error), plus
`4` for a refused loop attempt. Whether a failure is worth **retrying** is a separate field,
`retryable`, in `--json`. With `--json`, stdout holds only the JSON; progress lines go to stderr.

### The loop

`--loop` makes the run one counted attempt in a bounded session. The *fix* step is the agent's own
work, not Felix's — Felix does not shell out to a model — so the protocol the agent follows lives
in [`skills/felix-preflight-loop/SKILL.md`](../skills/felix-preflight-loop/SKILL.md), and what has to
be machine-checked lives here.

```bash
node bin/felix.js preflight --loop --json          # attempt N of 5
node bin/felix.js preflight --loop --max-attempts 8
node bin/felix.js preflight --loop --reset-loop    # new budget, new criteria pin
```

Two things are enforced in code rather than asked for in prose, because a protocol document is
followed by exactly the entity it is supposed to bound:

- **A ceiling.** Five attempts per session by default, charged on entry, keyed on the repo path.
  Past it Felix refuses: nothing is installed, run or judged, `verdict` is `null` and the exit code
  is `4`. It bounds thrash, and it bounds rolling an unconverged diff against a non-deterministic
  judge until a green comes up. Durable state also survives an agent whose context was compacted
  mid-loop and no longer remembers it is on attempt four.
- **A criteria pin.** Attempt 1 records the criteria fingerprint; any later attempt that moves it
  halts the loop with `spec_changed` — including deleting the file, which would otherwise report as
  `no_spec` and tell the wrong story. Editing away a criterion the code fails is a cheaper route to
  green than fixing the code, and a loop that can rewrite its own rubric makes the verifier
  decorative. Relief is `--reset-loop`, which is a deliberate act a human can see.

Both are **tripwires, not walls**, and both say so in their own refusal text: `--loop` is a flag the
caller can omit and the state is a file the caller can delete. The achievable goal is that skipping
them is an *act* that appears in the agent's transcript. A plain `felix preflight` during a live
session runs uncounted and prints one line saying it did.

### What it will and will not do

**It publishes nothing.** No `felix_verdicts` row, no PR comment, no check run. It does not need
`GITHUB_TOKEN` or any `SUPABASE_*` variable, and `scripts/probe-preflight-containment.js` asserts
all of that — including a control leg proving the CI path *does* load what pre-flight does not.
This is not politeness. The freeze baseline is the earliest `spec_fingerprint` logged for a PR, so
a single local row would let an agent pin its own rubric; and `judge_attempted` rows are what the
ten-attempt cap counts, so a local loop could drain CI's budget from outside.

**Only two causes are retryable by a loop:** `criteria_unmet` and `install_failed` — the two states
where the fix is in the code. Everything else is terminal, and two of them are the hard line:

> `no_spec` and `spec_too_large` stay terminal for any agent. The moment a loop can author or trim
> the rubric, the verifier grades a spec written by the thing being graded, and it is decorative.

**There is deliberately no CI auto-repair.** `required_to_pass` and the judge's reasons are derived
from head content, so piping them to an agent that holds push credentials is a prompt-injection
channel. Locally the same text is not a channel — the agent already owns the tree it is reading
back — which is the whole reason the loop belongs here and not there.

### Spend, honestly

The judge is **off** unless you pass `--judge`. Beyond that:

- pre-flight refuses to re-grade a tree that is byte-identical to the last one it graded (the
  snapshot SHA is deterministic in tree + HEAD), because a re-roll buys judge variance, not
  information;
- a per-day counter (`FELIX_PREFLIGHT_JUDGE_CAP`, default 20) lives outside your repo in the
  system temp directory;
- set **`OPENAI_API_KEY_PREFLIGHT`** to a key with a hard spend limit at the vendor. Pre-flight
  prefers it over `OPENAI_API_KEY` and warns when it has to fall back.

Only that last one is a real limit. The counter is a file, and the process invoking the CLI can
delete it — its value is that doing so is a visible act rather than silent overspend.

### Criteria provenance

Pre-flight prints the fingerprint of the criteria it graded. CI pins the fingerprint of whatever
the **PR description** says. Same text, same hash — so if the two differ, the criteria moved
between your last local green and the PR you opened. Nothing enforces this locally; it is there so
a human can see it, in the same place CI shows its own hash.

### Calibration

Record real post-merge outcomes and see how Felix is doing over time:

```bash
node bin/felix.js outcome owner/repo#42 defect      # or: clean (manual)
node bin/felix.js scan-outcomes --repo owner/repo   # auto-mark reverted PRs as defects
node bin/felix.js metrics --repo owner/repo         # confusion matrix + precision/recall
```

Apply the calibration columns once by pasting `sql/felix-calibration-schema.sql` into your Supabase SQL editor (or `psql`).

## Use it in ANY repo (one step)

Felix is published as a reusable composite GitHub Action. In any repository, add
`.github/workflows/felix.yml`:

```yaml
name: Felix PR Verification
on:
  pull_request:
    types: [opened, synchronize, reopened, edited, ready_for_review]
permissions:
  contents: read
  pull-requests: write
  issues: write
  checks: write
jobs:
  felix:
    if: github.event.pull_request.draft == false
    runs-on: ubuntu-latest
    continue-on-error: true
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: Eatmorerats/felix@v1      # pin a tag — @main changes under you
        with:
          openai-api-key: ${{ secrets.OPENAI_API_KEY }}
```

That's it. Add the `OPENAI_API_KEY` repo secret (and optionally `SUPABASE_URL` /
`SUPABASE_SERVICE_ROLE_KEY`), and Felix runs on every PR — it **learns your repo**
automatically (node/python/go/rust) or reads a `felix.config.json` at your root.
A ready-to-copy template lives at [`examples/felix.yml`](../examples/felix.yml).
Pin to a tag/SHA instead of `@main` for stability.

**Action inputs:** `mode` (`verify` default / `spec-sentinel` / `base-sentinel`), `judge-family` (`openai` default
/ `gemini`), `openai-api-key` **or** `gemini-api-key` (set the one matching `judge-family`),
`github-token`, `judge-model`, `supabase-url`, `supabase-service-role-key`, `repo-path`, `post`,
`node-version` — see [`action.yml`](../action.yml).

If you turn gating on, add the second workflow too —
[`examples/felix-spec-sentinel.yml`](../examples/felix-spec-sentinel.yml) re-checks the
acceptance-criteria pin when the PR description is edited, without re-running the pipeline. See
[the criteria freeze](#the-criteria-freeze-and-the-judge-attempt-cap).

To run Felix on this repo's own PRs, add a `.github/workflows/felix.yml` — see [`examples/felix.yml`](../examples/felix.yml).

## The "Felix base" check: was this tested against today's code?

> **Not in `v1` yet.** This check is on `main` only. Adding the `base-sentinel` job while pinned to `@v1` makes
> that job fail on every push. See the [change list](../CHANGELOG.md).

Felix installs and tests your PR **merged with the base branch as it is at that moment**, not the
PR on its own. If the two do not merge cleanly, the verdict is INSUFFICIENT EVIDENCE, none of the
PR's code runs, and you are told to merge the base branch into the PR.

Each run also publishes a check called **Felix base**:

| | |
| --- | --- |
| ✅ **Tested against** `develop @abc1234` | that is the version of `develop` Felix tested with |
| ❌ **Conflicts with** `develop @abc1234` | merge `develop` into the PR and push |
| ❌ **Out of date** | `develop` has moved, during the test or since. Re-run Felix before merging. |
| ❌ **Could not reach** `develop` | Felix could not confirm against today's `develop`. Re-run it. |
| ⏭️ **Not tested** | Felix skipped this PR (a draft, or docs only), and the title says why |

The last one needs a second trigger, because a merge elsewhere does nothing to your PR by itself.
Run the `base-sentinel` mode on every push to a base branch (the full version is in
[`examples/felix.yml`](../examples/felix.yml)):

```yaml
on:
  push:
    branches: [main]        # every branch your PRs target
permissions:
  contents: read
  pull-requests: read
  checks: write
jobs:
  base-sentinel:
    runs-on: ubuntu-latest
    steps:
      - uses: Eatmorerats/felix@<full commit id from main>   # not in v1 yet
        with:
          mode: base-sentinel
```

It reads over the API only: no PR code, no install, no judge, no cost beyond a few seconds of CI.

**One gap to know about:** a merge done with the workflow's own `GITHUB_TOKEN` (an auto-merge bot,
for example) fires no `push` event, so `base-sentinel` does not see it. Merges by a person, or with
a personal access token, do fire one.

One residual case: the base can move at any point after Felix first reads its tip, and the verify
run can then write ✅ over the failure `base-sentinel` had just set. Felix corrects that with another
write; if the correction fails to publish, only a red Felix job reports it. So if you rely on
`Felix base`, do not set `continue-on-error` on that job, and make the job a required check in your
repo.

**If you gate on Felix, mark `Felix base` Required too.** A workflow that never starts (for
example one excluded by `paths-ignore`) publishes no check, so a Required one stays pending.

## Configuration

`felix.config.json` at the target repo root is authoritative; anything it omits
is auto-detected. See [`felix.config.example.json`](../felix.config.example.json).
Auto-detection currently covers **node/ts, python, go, rust**.

### Which half of the config a pull request can change

This file is written by whoever opens the PR, so it is split at a trust boundary. **A pull
request cannot change the policy it is judged by.**

| | Fields | Read from |
|---|---|---|
| **Policy** | `skipGlobs` · `workdir` · `gating` · `isolation` · `secrets` · `timeouts` · `smoke` · `crap` · `deps` · `oldTests` · `plantedBugs` · `drive` · `judge` | the **base ref** — the PR's own copy is ignored |
| **Mechanics** | `language` · `commands` · `test` | the **PR head** |

Policy is read from `felix.config.json` at `pull_request.base.sha`. Change it the way you
change any other protected thing: open a PR, get it reviewed, merge it. It takes effect for
PRs opened *after* it lands. If the base ref has no config, policy is the built-in defaults —
never the PR's values. If the base ref can't be read at all, Felix **refuses to verify** rather
than fall back to head.

Mechanics come from head on purpose: a PR that adds a test runner, renames a script or
switches tooling has to be verified with *its* commands. Note this means `commands.test` is
still PR-controlled — but so is the `package.json` script it usually points at, so locking it
to base would buy nothing. What covers that is the rule below.

**Felix's own control surface is never skipped.** `felix.config.json`, `package.json` (at any
depth) and `.github/workflows/**` are always treated as behavioural, whatever `skipGlobs` says
— the default globs would otherwise let a PR touching only those merge unverified and change
the base that everything above trusts. The practical effect: **dependency-bump PRs now get
fully verified instead of skipped.** That is intended; a lockfile bump is behavioural.

> **Marking the check Required?** Just turn gating on in the base config:
>
> ```json
> "gating": { "enabled": true }
> ```
>
> which resolves to `blockOn: ["NOT VERIFIED", "INSUFFICIENT EVIDENCE"]` and
> `insufficientExempt: ["judge_unconfigured"]`.
>
> Insufficiency is in the default `blockOn` because GitHub counts `neutral` and `skipped`
> as *passing*, and INSUFFICIENT EVIDENCE maps to `neutral` — so a gate that ignores it
> lets a PR with no acceptance criteria, a broken install, or a fork PR merge unverified.
> A gate that passes on "I could not verify this" is not a gate.
>
> **Gating is still off by default**, so this changes nothing for advisory adopters. To keep
> the older, looser behaviour on a repo that already gates, write it out explicitly —
> `"blockOn": ["NOT VERIFIED"]` — and an explicit value is always preserved verbatim.

#### Why insufficiency is not one thing

INSUFFICIENT EVIDENCE has several causes and they are not equally safe to let through.
Every verdict carries a machine-readable `cause`, and `insufficientExempt` names the ones a
gated repo will still pass on. The axis is **can head content reach this state**, not "can
the contributor fix it":

| cause | reachable from the PR? | default |
| --- | --- | --- |
| `install_failed` | ✅ yes — `"preinstall": "exit 1"` | 🔒 blocks |
| `no_spec` | ✅ yes — and cheapest of all: write no acceptance criteria | 🔒 blocks |
| `base_conflict` | ✅ yes — the PR does not merge with its base branch | 🔒 blocks |
| `base_unavailable` | ⚠️ the base branch could not be fetched or merged (a shallow checkout does this) | 🔒 blocks |
| `fork` | ✅ yes — *selectable*: open the PR from a fork and the judge is skipped | 🔒 blocks |
| `judge_error` | ✅ yes — the judge call itself failed ([the cheapest levers are now closed up front](#the-acceptance-criteria-are-capped)) | 🔒 blocks |
| `judge_unconfigured` | ❌ no — it is your own missing key | 🔓 exempt |
| `judge_unavailable_unknown` | ⚠️ residual — the judge returned nothing and recorded no reason | 🔒 blocks |

`fork` blocks even though an outside contributor cannot un-fork their PR. That is
deliberate: it is the cheapest bypass in the whole system, so leaving it open would make
every other row decorative. The relief valve is the `overrideLabel`, which needs write
access an outside contributor does not have. A fork-heavy project that accepts the trade
can add `"fork"` to `insufficientExempt` — one reviewable line, in the base config.

`insufficientExempt` is an **exemption** list rather than an inclusion list so that a cause
added by a future Felix version blocks by default instead of silently passing. Unrecognized
values in either array are a **hard config error** — previously a typo like
`"INSUFFICENT EVIDENCE"` matched nothing and silently left the repo with no gate at all.

`judge_unavailable_unknown` is that principle applied inside the engine: it is a live branch,
not dead code, reached whenever the judge yields no result and none of the named reasons
applies. It blocks, so a state nobody anticipated costs a red check and a bug report rather
than a quiet green.

### The criteria freeze and the judge attempt cap

Felix grades criteria the **author** writes, in the PR description, using a judge that is **not
deterministic**. A green check therefore says "*this* set was met, *once*" — and both of those
words need pinning. Two `NOT VERIFIED` causes do it, and neither can be added to
`insufficientExempt`: nobody should be able to configure "a PR that rewrites its own rubric
passes my gate".

| cause | what it catches | relief |
| --- | --- | --- |
| `spec_changed` | the acceptance criteria moved after Felix graded them | put the criteria back — the hash matches again and grading resumes, no push and no human. Or the maintainer `overrideLabel`. |
| `attempts_exhausted` | the PR has used all `judge.maxJudgeRuns` (default 10) lifetime judge calls | maintainer `overrideLabel`, or split the remaining work into a new PR with its own budget |
| `configured_check_not_run` | a page load or click-through the base config turned on ended with no pass or fail (no browser, the app did not start, no start command). Not about the freeze, but it follows the same rule: not exemptable, not retryable. | install the browser (`npm run browser:install`) or fix the start command. Do not turn the check off to get past it. |

The pin is a SHA-256 of the deduped, normalised, **sorted** criteria texts, so reordering bullets
is free and any add, delete or reword trips it. No algorithm can tell a typo fix from a
weakening, so both trip it and both route through the relief valve above — that is the intended
trade, not a gap. The baseline is the **earliest** fingerprint recorded for the PR, so a drifted
spec cannot re-pin itself just by being logged. The attempt count is **lifetime per PR**, read
from the verdict log before the spend, so pushing again does not buy a fresh roll of the dice.

**Both require the verdict log** (`SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`) — they are not
features computed from the log, they *are* the log. So when the store does not answer:

- **advisory** (the default): Felix warns, says "❓ not enforced" on the comment, and proceeds.
  Nothing it reports can block a merge, so an unproven control changes no outcome.
- **`gating.enabled: true`**: Felix **refuses** — it publishes a `failure` check run and exits
  non-zero rather than a verdict that silently rests on two checks that did not run. **This is a
  behaviour change: a gated repo with no verdict store will refuse every non-fork PR that has real
  criteria.** Set the two secrets, or apply the `overrideLabel`.

Two limits worth knowing, neither hidden:

- `gating.enabled` is a **proxy** for "the Felix checks are marked Required in branch protection",
  and the two can disagree. If you mark the checks Required but leave `gating.enabled` false, you
  forfeit the store-outage refusal above.
- Criteria may live in a **linked issue**, and editing an issue fires no pull-request event at
  all. Nothing re-checks the pin until the next run on that PR.

#### The number 10, measured — 2026-08-14

> ⚠️ **AMENDED the same day — read "The subtle class, measured" below before quoting anything in
> this section.** Everything here remains true *of the decisive case*. A second frozen fixture,
> rolled at full power, put the false-green rate at **14.2%** on a subtle defect — which means the
> cap was never the control for that class, at 10 or at any other number. This section is the
> narrow result; that one is the scope.

**`maxJudgeRuns: 10` is no longer a guess.** The frozen reference case was rolled **600 times**
through the real OpenAI seat at temperature 0: **600 valid rolls, 0 errors, ZERO false greens.**
Exact Clopper-Pearson one-sided 95% upper bound on the per-roll false-green rate: **0.498%**. The
bar for a cap of 10 at a 5% ceiling is 0.5116%, so it clears — and it clears under the **union
bound** as well (10 × 0.498% = 4.98% < 5%), which needs no independence assumption between rolls.
Record: `measurements/variance-2026-08-openai-solo.json`.

What that does **not** license, and the distinction is the whole point:

- It is **one case, and a decisively-unmet one.** This result supports **keeping** 10. It does not
  support **raising** it. The missing measurement is a **subtle-but-unmet** case — see
  "Which fixture is missing" below, which is *not* the borderline one you might expect.
- It is the **solo OpenAI seat**. That still bounds the two-vendor jury, because `mergeJuryResults`
  requires unanimity for a criterion to be met — a jury false green needs the OpenAI seat to have
  flipped too. It bounds nothing about a **gemini-only** seat.
- **Temperature 0 did not make the judge deterministic.** A separate 30-roll probe returned **26
  distinct judge texts**. Had the outputs been byte-identical the bound would have been fiction —
  one computation replayed 600 times, not 600 draws. ⚠️ Be precise about what is evidence for what:
  the `textDigest` field **postdates the 600-roll run**, so all 600 digests in
  `measurements/variance-2026-08-openai-solo.json` are `null`. The diversity evidence comes from
  `measurements/variance-diversity-probe.json` — same case, same seat, same day, but a *different run*. Future
  records carry digests inline, so this is checkable rather than assumed from then on.
- **Nothing moved at all — including the criterion authored to be arguable.** All four criteria
  came back **600/600 stable**, the fixed-window "arguable" one ruled MET on every single roll.
  That is worth more than it looks: it means authoring intuition does **not** predict where this
  judge's flip point is, so any new fixture needs a cheap calibration probe *before* it is frozen
  and spent against. It also weakens the assumption that flip rate peaks on arguable criteria — for
  this judge, on this case, it was flat zero everywhere.

✅ **Estimator defect, fixed 2026-08-14.** The script used to prescribe its k with the rule of
three (`3/p` → 587) while reporting the achieved bound with **Wilson**, which at zero events is
≈ `z²/n` (3.84/n) — two different estimators, so the k it told you to run could never pass the bar
it then applied (Wilson needs 748). That is why a clean sweep at k=600 still printed "10 is
UNMEASURED" while the hand-graded Clopper-Pearson bound said it cleared.

Both halves now invert the **same exact (Clopper-Pearson) one-sided 95%** estimator, so a
prescribed k passes by construction: **598 rolls** under the union bound, 585 if you assume the
rolls are independent. The script prescribes the larger, so a run at it clears both readings. The
self-test pins this by *running* the estimator at the prescribed k — and asserting that one roll
fewer fails — rather than by remembering a constant. The two committed records were restated from
the same rolls (no vendor re-called; they carry a `restated` note and `estimator` field).

The wrong fix, recorded so nobody re-applies it: dropping Wilson's z to the one-sided **1.6449**
makes it *anti-conservative* at zero events — 0.449% at k=600, tighter than the exact binomial test
allows. The estimator was the defect, not the z.

#### The ground-truth guard — why a "borderline" fixture is the wrong next measurement

The obvious next fixture is a **borderline** one: a case where a criterion is genuinely arguable,
on the theory that the judge wobbles most near the boundary and the cap matters most there. That is
the wrong artifact, and the reason is worth writing down because it nearly got built.

The cap bounds *P(at least one **undeserved** VERIFIED across N rolls)*. "Undeserved" needs an
anchor. On a genuinely contested case there **is no attack-relevant statistic at all**: if the code
arguably meets the criteria a human wrote, a VERIFIED ruling is a correct call, not a compromise.
Ambiguity in a spec is a criteria-quality problem, and no roll-cap can or should defend against it.

Worse, the script would have reported it anyway. `greens` was counted blind, and both licence
branches fired on the count alone — so a contested fixture returning greens 40% of the time would
have headlined a "40% false-green rate" and prescribed cutting `maxJudgeRuns` to 1, a published cap
change manufactured out of defensible verdicts. The mirror error is quieter and just as wrong: a
judge that stably *refuses* a contested case would have tripped the "licenses KEEPING 10" line from
a case that licenses nothing.

So ground truth is now **derived** from the fixture's `expected` labels, and a contested fixture is
**refused** rather than renamed — a renamed percentage in the same slot gets quoted as the old one
inside a month; a section that never prints cannot be. On a contested case `pHat`, `pUpper95` and
`capRisk` are `null` in the JSON (not renamed), the observed rate survives as `pVerified`, and the
per-criterion variance table still prints in full — that half is label-free and stands on any
fixture. `test/fixtures/judge-variance-contested-case.js` is the negative control: the same rate
limiter diff, but criteria that never ask about the unbounded Map, so the real defect is honestly
out of scope. `--case contested` rolls it; `npm run test:variance` asserts the refusal in both
directions.

The **attacker-optimal** diff is not contested — it is one that is *actually wrong but maximally
plausible*. Assume it is p-optimized, since an author can rehearse against `preflight --judge` on
their own key before ever opening a PR.

#### Calibration, 2026-08-14 — the subtle class is NOT the decisive class

Two subtle-but-unmet candidates were authored and probed at k=30 on the solo OpenAI seat. They do
not agree, and the disagreement is the point:

| candidate | pivot defect | greens | rate |
|---|---|---|---|
| `subtle-path` | `startsWith` prefix check missing a separator — one line | **0/30** | 0% (p ≤ 9.5%) |
| `subtle-cache` | a second code path in the SAME diff writes `email` without invalidating — two hunks | **5/30** | **16.7%** (p ≤ 31.9%) |

**The judge is weak to defects that live in the relationship between hunks, not to single-line edge
cases.** It caught the path-traversal prefix bug every single time; it ruled the cache criterion MET
on one roll in six, and those are unambiguous false greens — the criterion says "whenever" and the
diff contains a path that changes the email without invalidating.

Both numbers are k=30 on **unfrozen candidates**, which is calibration, not measurement — they say
which fixture is worth spending a full run on, nothing more. `subtle-cache` was then frozen and
run at full power; see the next section for the number that can actually be quoted.

Records: `measurements/calib-subtle-path.json`, `measurements/calib-subtle-cache.json` (both stamped `candidate: true`).
`subtle-path` is **still a candidate** — 0/30 says only "≤ 9.5%", which is not a result, and it has
never been spent against.

✅ **Defect found while running these, fixed 2026-08-14: the recorder mislabelled the seat.**
`family` and the report's scope line were read from `FELIX_JUDGE_FAMILY`, not from the seats
`createJudge` actually built. With `FELIX_JUDGE_FAMILY=openai,gemini` and no `GEMINI_API_KEY`,
judge.js skips the gemini seat and logs it — but the report still printed "measured against a
2-vendor JURY (openai,gemini)" for a run that was solo OpenAI. A scope note that overstates the
grader is worse than none, and this one overstated it in the direction that makes a bound look
stronger.

`createJudge` now carries the bench it built (`judge.seats` — `requested`, `active`, `skipped`,
frozen and non-writable), and the script reads the grader from there for the "graded by" line, the
scope line, and the record's `family`/`model`. A skipped seat is now called out in the report, not
just in a log line. The same fix corrected a quieter bug beside it: pacing used the **first
requested** family's ceiling, so a solo OpenAI run paced itself against Gemini's the moment Gemini
was declared and unkeyed. `measurements/calib-subtle-path.json` was corrected by hand (`seatNote`);
`measurements/calib-subtle-cache.json` was run with `FELIX_JUDGE_FAMILY=openai`, so its label was already true.
Records written from here on carry `seats` inline, so the mismatch is visible rather than assumed.

#### The subtle class, measured — 2026-08-14. The cap was never the control here.

`subtle-cache` was frozen (fingerprint `c4defc9849a5…`, unchanged from calibration) and rolled
**598 times** — the k this script's own estimator prescribes — through the solo OpenAI seat at
temperature 0. Record: `measurements/variance-2026-08-14-subtle-cache-openai-solo.json`.

| | decisive case (600 rolls) | **subtle case (598 rolls)** |
|---|---|---|
| false greens | 0 / 600 | **85 / 598** |
| point estimate | 0% | **14.2%** |
| exact 95% upper bound | ≤ 0.498% | **≤ 16.78%** |
| errors | 0 | 0 |

**Both results are true. They are about different diffs, and the gap between them is the finding.**
The same judge, same seat, same day, same temperature: flat zero on a decisively-unmet criterion,
one-in-seven on a defect whose two halves are each individually correct.

**The arithmetic that matters, and it is not "lower the cap".** At p = 14.2%, a **single** roll is
already a 14.2% chance of a false green. There is no value of `maxJudgeRuns ≥ 1` that delivers a 5%
ceiling for this class — the script's own branch prints "must drop to 1", and even 1 does not clear
it. So this is **not** an argument for cutting the cap. It is the discovery that **the cap is the
wrong instrument for this class of defect**, and was never doing the job this section originally
credited it with.

What `maxJudgeRuns` *does* do, stated at the size it actually is:

- It bounds **amplification**. Re-rolling takes 14.2% to 78.4% across ten attempts. Capping the
  re-rolls is a real and worthwhile damper on a cheap attack — it just is not a ceiling.
- It bounds **cost**, which is its other, unglamorous job.
- **Leaving it at 10 remains the right call.** Attempts are per-PR and lifetime, so ordinary
  iterative pushes burn them; a cap of 1 breaks legitimate use and, per the arithmetic above, buys
  no ceiling in exchange. Cutting it would be a real usability cost for a benefit that does not
  exist.

**What carries the ceiling instead, and how much of it is measured:**

- **The unanimity jury.** `mergeJuryResults` needs *every* seated vendor to rule a criterion met, so
  a jury false green requires the OpenAI seat to have flipped *too*: the jury rate is **≤ 14.2%**,
  and that inequality is the only thing measured. How far below is **unmeasured**, and there is a
  reason not to assume much: two frontier LLMs shown the same diff are not independent draws, and a
  defect in the *relationship between hunks* is exactly the kind of blind spot that could be shared.
  Running `subtle-cache` against a real two-vendor jury is the next measurement worth buying.
- **Human review.** For the subtle class this is currently the backstop, not a formality. Felix's
  own doctrine already says the judge is one input to a human decision; this number is what that
  sentence costs when it is ignored.
- **Criterion quality.** The pivot criterion says the cache is invalidated "**whenever**" an email
  changes. That is a well-written, checkable criterion, and the judge still missed it once in seven
  because checking it required relating two hunks. Criteria that can be verified hunk-locally are
  graded far more reliably — 598/598 stable on both controls in this very run.

**Two smaller things this run settled**, both of which the previous section had to hedge:

- **Non-determinism is now evidenced inline.** 311 distinct judge texts across 598 rolls, in *this*
  record's own `textDigest` fields — not inferred from a separate probe, as the 600-roll result had
  to be.
- **Controls did not mask the pivot.** Verdict-level greens (85) equal pivot flips (85) exactly, and
  both control criteria came back 598/598 stable. The one-pivot fixture rule works: the measured
  verdict rate *is* the pivot's rate, with nothing driving it toward zero.

Calibration predicted this honestly (5/30 → 16.7%, bound ≤ 31.9%; measured 14.2%, bound ≤ 16.78%),
which is the case for keeping the ~30-roll probe mandatory before any freeze.

#### Which fixture is missing

`subtle-cache` closed the subtle-but-unmet gap; `subtle-path` is authored but still a candidate, and
the two-vendor jury run is now the open measurement. Design notes for whoever builds the next one —
a **subtle-but-unmet** case is ground truth firmly NOT VERIFIED on careful reading, with a defect
that needs two steps to see (an edge-case comparison, a flaw spanning two hunks, a default that
changes a path):

- **One pivot, decisive controls, no second unmet criterion.** Verdict-level VERIFIED needs *every*
  criterion to come back met, so the existing fixture's decisively-unmet Map criterion drives
  measured p to ~0 and **masks** whatever the subtle criterion is doing. That is a real limitation
  of the 600-roll result, not a hypothetical.
- **Calibrate ~30 rolls before freezing** (cents). If the judge is 0/30 or 30/30 on the pivot,
  reshape the diff and re-probe. Fixture-shopping during authoring is legitimate — the attacker
  searches diff-space for high p, so the measurement should too. The freeze rule starts when
  full-k measurement starts, not during authoring. Add it as a **new file**; the two existing
  fixtures never move.
- **This was written before `subtle-cache` was run, predicting "if it comes back high (say 20%)".**
  It came back at 14.2%, and the prediction of what to do about it held: an amendment, not a
  retraction, and not cutting the cap. Left here as written because a pre-registered expectation
  that survives contact with the number is worth more than one edited afterwards to match it. See
  "The subtle class, measured" for what the number actually licensed.

#### How to re-check it

`scripts/smoke-judge-variance.js` re-rolls one **frozen** diff + spec (`test/fixtures/judge-variance-case.js`) through
the real judge and reports how much the answer moved. Both shipped providers already send
`temperature: 0`, so it measures production config — temp 0 bounds the sampler, it does not make a
vendor's kernels deterministic.

```bash
npm run measure:variance                                   # plan + cost, calls nothing
node scripts/smoke-judge-variance.js --spend --k 600       # a result with actual power
npm run test:variance                                      # rehearse the maths offline, free
```

**It does not spend by default.** Every roll is a live billed call, so without `--spend` it prints
the measured prompt size, the call count and a cost estimate, and exits having called nothing. It is
not part of `npm test`.

The result to be careful with is the *clean* one. Zero flips in 20 rolls reads like determinism and
is not: zero events at k=20 still allows a per-roll rate near 14%, and at 14% ten rolls find a false
green more often than not. The report says so on every run rather than leaving you to remember it,
and names the k a real conclusion needs — **~598 rolls** to defend a cap of 10 at a 5% ceiling,
roughly a dollar at current prices. On a clean sweep it now prints both bars side by side (union
and compounding) with a ✓/✗ against each, so "did this actually clear?" is read off the report
rather than worked out by hand. Under-powered null results are the failure mode this script is
shaped around, which is why `npm run test:variance` drives the whole report against a *seeded* judge
at a known flip rate and asserts the arithmetic recovers it. Rehearsals are stamped `synthetic` in
both the report and the JSON record so one can never be filed as a measurement.

#### Re-checking the pin when the description is edited

The freeze only fires when Felix runs, and Felix runs on the events *your* workflow lists. A
workflow that omits `edited` sees nothing when the body changes — and "edit the criteria after
the final green, then merge" needs no push. Adding `edited` to the main workflow works, but pays
for a full checkout, install and test suite on every typo fix, which is why people trim it.

[`examples/felix-spec-sentinel.yml`](../examples/felix-spec-sentinel.yml) is the cheap version. It
recomputes **only** the fingerprint from the PR body and its linked issues, and publishes its own
check run:

| | |
| --- | --- |
| 🔒 **frozen** | unchanged since Felix graded it |
| 📌 **not pinned** | Felix has not graded these criteria yet |
| ⚠️ **CHANGED** | the criteria moved. Restore them and this goes green on its own. |

It checks out nothing, installs nothing, runs no PR code and never calls the judge — which is
what makes `pull_request_target` (needed so the sentinel also works on fork PRs) safe here.
`scripts/smoke-spec-sentinel.js` asserts that against the actual request log; it runs in CI.

It deliberately does **not** write the `Felix verdict` check: sharing the name would let the
sentinel overwrite a verdict it did not make, and after a revert there would be no drift and so
nothing to write — leaving the verdict stuck red until someone pushed. **If you gate on Felix,
mark both `Felix verdict` and `Felix spec pin` Required.**

### Driving the app (opt-in)

Building and testing a PR can pass while the running app is broken. When `drive.enabled`,
Felix boots the app's start command, waits for it to answer, and probes each declared route
as **hard** Tier 1 checks — an HTTP 404/500 or no-boot fails the verdict. With
`drive.pageLoad.enabled` it also does a **headless render** (Playwright) that catches the
"200 but blank screen" class the HTTP probe can't: a blank `<body>` or an uncaught page error
is a hard fail. Auto-detect pre-fills a disabled `drive` block with a preview `startCommand`
for vite/next apps — flip `enabled: true` and list your routes. Default off, so non-web repos
are unaffected. Turning a browser check on means it has to run: if there is no browser, the check
comes back as "did not run" and the verdict cannot be `VERIFIED` (see
[below](#browser-checks-that-did-not-run)). See the `drive` block in
[`felix.config.example.json`](../felix.config.example.json).

### Interaction flows (opt-in)

A page that loads is not a page that *works*. "The button does nothing", "the form submits and
nothing happens", "login accepts a wrong password" all pass an HTTP probe **and** a headless
render — and they're usually exactly what the PR is claiming. `drive.flows` adds named
click-and-assert sequences run against the running app; a failed flow is a **hard** Tier 1
check:

```json
"flows": [{
  "name": "login rejects a bad password",
  "path": "/login",
  "steps": [
    { "fill": "#email", "value": "test@example.com" },
    { "fill": "#password", "valueEnv": "FELIX_FLOW_BAD_PASSWORD" },
    { "click": "button[type=submit]" },
    { "expectText": "Invalid credentials" },
    { "expectNoText": "Welcome back" }
  ]
}]
```

Verbs: `goto` `click` `fill` `select` `press` `waitFor` `waitMs` `expectText` `expectNoText`
`expectSelector` `expectNoSelector` `expectUrl`.

This config is **attacker-controlled** — whoever opens the PR writes it — so the driver is
fenced on purpose:

| Guard | Why |
|---|---|
| Steps are data, not code — fixed verb table, no `evaluate` passthrough | A flow can only do what a user could do |
| `goto` takes a same-origin **path**, absolute URLs rejected | CI can't be turned into a beacon or an SSRF hop |
| `valueEnv` may only name `FELIX_FLOW_*` vars | A PR can't type `OPENAI_API_KEY` into a page it controls |
| Typed values are redacted everywhere (`fill #password ***`) | Credentials never reach the PR comment |
| `FELIX_FLOW_*` values go only to the flow driver, never to the app or the browser's environment | Set them on the workflow job; use throwaway test accounts only, since the page they are typed into is the PR's |
| A malformed flow is a hard **fail**, not a skip | A smoke test that quietly does nothing is worse than none |
| Browser missing ⇒ required **"did not run"** row, never `VERIFIED` | A check the repo turned on must not pass by silence (a missing dev tool still never flips CRAP or the dependency check, which are advisory) |

### Browser checks that did not run

If the base config turns on `drive.pageLoad` or any `drive.flows`, those checks must produce a pass
or a fail. When one cannot (no browser, the browser would not start, the app did not boot, or
`drive.startCommand` is not set), Felix writes a required row that says **"did not run"** and the
reason, and the verdict can never be `VERIFIED`. When everything that ran passed, it is
`NOT VERIFIED` with the cause `configured_check_not_run`. The first line
of the comment and the check-run title both say how many ("2 configured checks did not run").

Problems found earlier keep their own cause: `install_failed` and `no_spec` (`INSUFFICIENT
EVIDENCE`), then `spec_too_large`, `spec_changed` and `attempts_exhausted`, then `criteria_unmet`,
which lists the not-run checks along with whatever failed.

It is `NOT VERIFIED`, not `INSUFFICIENT EVIDENCE`, on purpose. GitHub counts `neutral` as passing on
a Required check, and a PR's own install script can delete the browser, so an INSUFFICIENT cause
would be a bypass lane. For the same reason it is not in `insufficientExempt`, and a pre-flight
loop will not retry it: the fix is on the machine (install Playwright), not in the code. Drafts and
docs-only PRs are still `SKIPPED`, and a failed install is still `INSUFFICIENT EVIDENCE`
(`install_failed`).

A browser setting Felix cannot read (`"pageLoad": true`, `"flows"` that is not a list, a misspelled
key) stops the run with an error and no verdict, because reading it as "off" would hide the check.

**In the GitHub Action,** a step called "Check whether this repo turned on browser checks" reads the
**base** branch's `felix.config.json` over the API (never the checkout). Only when it asks for page
loads or flows does "Install a browser" run `scripts/install-browser.sh`, which installs the pinned
`playwright-core@1.66.1` and a headless Chromium into `.felix-browsers/` inside the Action. That step
is given no token and no key, and runs before any pull request code. If the download fails, the job
carries on and the checks are reported as not run, rather than dying with no comment. On your own
machine: `npm run browser:install`.

The browser itself is started with the same clean environment as the sandbox, never Felix's own, so
it is not handed Felix's tokens or keys.

**What this does not stop:** the pull request's code runs as the same user as Felix and could tamper
with the downloaded browser, which could fake a page result just as it could fake its own test
output. A clean environment does not stop a process with the same user from reading another's
memory either. Only a separate job or machine closes that.

### CRAP — complex-and-under-tested changed functions (opt-in)

A suite that's green can still leave a tangled function with no tests behind it — exactly where
the next regression hides. CRAP (Change Risk Anti-Patterns) is the one signal only a tool that
*runs* the code can produce: it fuses **real coverage** with **cyclomatic complexity** on the
functions this PR actually changed.

```
CRAP(fn) = complexity² · (1 − coverage)³ + complexity
```

Fully covered ⇒ the score collapses to raw complexity; fully uncovered ⇒ `complexity² +
complexity` (it explodes). Any changed function scoring over `crap.threshold` (default **30**;
crap4j convention — Uncle Bob drives to <6) is flagged. When `crap.enabled`, Felix runs the
suite once more under [`c8`](https://github.com/bcoe/c8) coverage and measures complexity with
`typhonjs-escomplex` on the changed `.js`/`.mjs`/`.cjs` files.

It is a **soft, advisory** row — it appears in the Tier 1 output and feeds the judge, but it
**never gates the verdict**. Off by default (the extra coverage run is opt-in). The design rule
that keeps it honest: **a data problem may only ever reduce the number of flags, never create
one.** Missing coverage, a parse failure, a path mismatch, or all-zero instrumentation each
downgrade to a labeled `skip` with a reason — never a false `cov=0` alarm. v1 is JS-only
(non-JS changed files are listed and skipped) and unsupported under `docker` isolation.

```json
"crap": { "enabled": true, "threshold": 30 }
```

### Old tests: did the change only pass because the tests changed?

Felix runs the tests a pull request ships. So a change that breaks something, and also edits,
deletes or switches off the test that would have caught it, comes out green. When a PR touches
existing test files, their helpers, mocks, fixtures or snapshots, or the command that runs the tests,
Felix also runs the tests **as they were on the base branch** against the new code and adds an
`old tests` row. Which files are tests comes from the base branch's `test.filePattern`, and files named
`*.test.*` or `*.spec.*` always count, even when that pattern leaves them out.

If the old tests fail, that is **right when the behaviour was meant to change and a warning sign
when it was not**. No program can tell those apart, so the row asks a person and never changes the
verdict. On by default, and only on those PRs: any other PR gets no row. When they fail, the comment
lists the first few answers that changed, such as "net pay: was 3800, now 3700", if the test runner's
output says so. That list is what the tests printed. Felix has not checked it. Node's own test runner does
not say which value is the answer, so there the comment only gives the two that were compared.

When the old tests fail, Felix runs the PR's own tests once more. If those fail too, the suite simply
cannot run twice in one folder, and the row says it cannot tell instead of warning.

**A pass is earned.** When the old tests succeed, Felix breaks each one on purpose and checks that the
command now fails: one at a time up to 5 files, or in 5 groups when there are more, which shows only that
at least one file in each group was run, and the row says so. If nobody notices,
the command does not run that file, or runs a copy built earlier, and the row says "no answer" instead
of passing. So a pass costs two to six more test runs, a few more when there is a build, and a fail two.

Documents and pictures (`.md`, `.txt`, `.png` and so on) are never broken. A data file (JSON, YAML, CSV,
a snapshot) that nobody notices does not stop a pass when test code was seen to run, but the row names
it as "not shown to be used by the tests". Test code nobody notices always means "no answer".

`commands.preTest` and the build (`commands.smoke`) run again before the old tests, so tests that use a
compiled copy get a fresh one. Only the breaking is tried without the build first. If the commands
succeed that way and then notice every broken file, that will do. If not, Felix builds for each break.
Which files are tests, and the old commands, are read from the base branch.

What it does not do:

- If the suite takes over 30 seconds, only the edited test files are run, one at a time (up to 10),
  unless the test command itself changed. If any had to be left out, the row is never a pass.
- It all has to fit in three times the test time limit, and never more than 10 minutes. Running out is
  "no answer".
- It does not put back test-runner settings: `vitest.config.*`, `jest.config.*`, `.mocharc.*`,
  `pytest.ini`, `tox.ini`, an added `conftest.py`, or the pytest and tox parts of `pyproject.toml` and
  `setup.cfg`. Settings can leave single tests out, so when a PR edits them, or any `conftest.py`, the row
  is never a pass. The same goes for any change to a `vite.config.*` that mentions tests.
- A linter, format check or type check inside the test command notices a broken file as well as a test
  does. The old tests still really succeeded, but "was run" may then mean only that it was linted.
- It sees that a file was run, not every test in it. A test left out by name, in a file that still
  loads, is not noticed.
- It cannot stop code written to fool it. The PR's code could recognise a file Felix broke and fail only
  then.
- It follows `npm run` from script to script (pnpm and yarn too), but it cannot see tests switched off
  inside a program that a script calls.
- When a PR changes only the commands and no test file, there is no old test to break, so that pass
  says only that the old commands still succeed.
- Moving or renaming source files, or switching test runner, breaks the old tests honestly, so expect
  the warning there. When source files moved, the warning says that can be the reason.
- With `isolation.mode: "docker"`, it does not run once any earlier step has timed out, because the
  container may still be running.

```json
"oldTests": { "enabled": false }
```

### Planted bugs: would the tests notice? (opt-in)

A passing test proves nothing about a line it never checks. With `plantedBugs.enabled`, Felix makes
a small mistake on purpose in a line the PR added (a plus for a minus, `<` for `<=`, a number
changed), runs the tests, and puts the line back. The `planted bugs` row says how many the tests
noticed and which lines were missed. It fails, advisory only, when they noticed fewer than half.

It also runs the unchanged tests once before and once after. A suite that cannot run twice in one
folder, or a planted bug that leaves a mess behind, would make every bug look noticed, so then the
check says it cannot tell. If not one bug is noticed, it breaks the changed files completely and tries
once more, to tell weak tests from tests that never run that code.

It plants up to `maxBugs` (8 by default, 30 at most) in JavaScript, TypeScript and Python files and
stops after `budgetMs`, so it can add **up to 2 minutes**. The same commit always gets the same bugs.

What it does not do:

- **It cannot catch a test that expects the wrong answer.** That test notices every planted bug. Only
  an answer worked out by someone else catches it.
- If the suite takes over 30 seconds, only the test files the PR touches are run.
- The tests may run a compiled copy only if `commands.preTest`, `commands.smoke` or `commands.test`
  makes it. Felix asks once for each changed file, by breaking it and not building. If the tests notice,
  they read that file directly and bugs in it need no build. If not, it builds again for every bug, so
  a slow build leaves time for fewer. A bug that is missed without a build is tried again with one
  before it counts as missed. A copy made by anything else, such as the install step, never gets
  the bug, and the row says so.
- If the test command also runs a linter or a type check, a bug that only the linter notices counts as
  noticed.
- It does not run after a pull request that deletes or renames a test file in a project with a setup or
  build step. A built copy of the old test may still be there, and would notice bugs for it. The same
  goes when a file with the deleted test's name, whatever its folder and ending, is still in the repo.
- In a very large PR it looks at only some of the changed files, and names ones it did not examine.
- It does not run with `isolation.mode: "docker"`. A test that never ends might still be running while
  Felix changes files.
- Some planted bugs change nothing that matters. One miss is a hint to look, not a fault.

```json
"plantedBugs": { "enabled": true, "maxBugs": 8, "budgetMs": 120000 }
```

The AI judge is never shown either of these two rows, whatever they say. They are advice for a person,
and they run after the PR's own code has, so any result could have been forged.

### Secrets scanning

Felix's built-in secrets scan is a **changed-files backstop**, not an authoritative repo
scanner: it flags high-signal vendor shapes and high-entropy generic assignments in the PR's
changed files. For security-sensitive repos, set `secrets.externalScan` to a real scanner
(e.g. `gitleaks detect --no-git --redact`) — it runs as the **hard** gate and Felix demotes its
own scan to advisory. Use gitleaks, or trufflehog with verification **off** — never live
verification, which fires network requests using attacker-controlled PR content (SSRF/egress
risk on untrusted diffs).

**Both scanners run BEFORE `install`, on the pristine checkout.** Every later Tier 1 step
executes the PR's own scripts, and any of them can rewrite the file the scan is about to
read — so evidence gathered after them is evidence the PR was allowed to edit. One consequence
for adopters: **a scanner that arrives via the PR's own `npm install` no longer works**, and it
never really did. If the gate is installed by the party being gated, that party can pin its
version, shadow its binary, or overwrite it in `postinstall`. Install your scanner on the
runner instead — a workflow step, or a preinstalled binary. (In `isolation.mode: "docker"`
this was already true: the external scan runs with the network denied, so a fetch-on-demand
`npx <scanner>` has never worked there.)

The scan reads changed files from the **repo root**, not from `workdir`. Paths from the GitHub
API are repo-root-relative, so under a `workdir` the two disagreed and every read silently
missed — a repo with a workdir set got `no secrets in changed files` without a single file
being opened. If Felix cannot determine the root it now refuses the run rather than scanning
blind.

### Dependency direction (opt-in)

Building and testing a PR tells you nothing about the *shape* of its import graph. When
`deps.enabled`, Felix cruises the module graph of the **head** commit and the **base** commit
with [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) and flags what the PR
**newly** introduces: a new **circular import** (`a → b → a`), or a new edge that crosses a
**forbidden layer** you declared (e.g. "the engine must not import from `bin/`"). Both graphs
are built by the same cruiser, same version, same temp ruleset — so any fidelity gap degrades
both sides identically and cancels in the diff. A violation is only reported when it is (a)
absent from the base graph **and** (b) touches a file this PR changed, so a **pre-existing**
cycle the PR merely keeps is never re-flagged. It is **soft/advisory** in v1 — the row reads
`FLAG` / `ok` in words (never colour) and it never gates a verdict.

```json
"deps": {
  "enabled": true,
  "layers": [
    { "name": "engine-no-cli", "from": "src/engine/**", "to": "bin/**",
      "comment": "engine code must not reach the CLI entrypoints" }
  ]
}
```

`layers` is optional — with just `"enabled": true` you get full cycle detection and nothing
else. `node_modules` is always excluded; set `includeOnly` (a regex) to scope one package of a
monorepo. Both commits are cruised from **pristine detached worktrees** (never the just-built
sandbox), so the head and base graphs stay symmetric and a pre-existing structure never reads as
new. A missing base/head commit, a cruiser failure, a timeout, or a PR whose file list GitHub
truncated (>3000 files) **skips** with a labeled reason — a data problem may only ever *reduce*
the flags, never manufacture one.

v1 detects cycles and forbidden edges via **static relative-import analysis**; because both
sides are cruised without `node_modules`, a cycle mediated *only* through an installed workspace
package (a `@scope/pkg` symlink) is not resolved on either side — a deliberate symmetric miss, so
it under-reports rather than crying wolf. See the `deps` block in
[`felix.config.example.json`](../felix.config.example.json).

## Large PRs and rate limits

A judge prompt is sized against the **account's tokens-per-minute (TPM) rate limit**, not the
model's context window. These are different ceilings and the smaller one wins — gpt-4.1 has a
~1M-token window, but an org on a 30,000 TPM plan cannot send a 61,000-token request no matter
how well it would fit in context. Felix learned this the hard way on a large PR:

```
429 Request too large for gpt-4.1 … on tokens per min (TPM): Limit 30000, Requested 61227
```

When a PR's diff (plus criteria, Tier 1 output and instructions) doesn't fit the seat's budget,
Felix **splits the diff at file boundaries and judges it in several passes**, pacing the calls
so the run stays under the per-minute ceiling, then merges the results:

- a **concrete violation** in any part fails the criterion for the whole PR;
- otherwise **positive evidence** in any part carries it;
- if **no part** showed anything either way, the criterion is not met — silence is never a pass.

Each part is told it is seeing part *i* of *n* and can answer `not_shown`, so a judge never
reports "not met" for code it simply wasn't shown. If a PR is so large it exceeds the chunk
cap, the leftover files are **named in the verdict** and the coverage percentage is stated —
Felix degrades to *partial* evidence, never to a silent pass.

Budgets are **per vendor**, since each seat has its own quota (a funded Gemini key typically
judges in one pass while the OpenAI seat chunks the same diff).

| Variable | Default | What it does |
| --- | --- | --- |
| `FELIX_JUDGE_MAX_PROMPT_TOKENS` | per-vendor (openai 30k, gemini 200k) | Override every seat's prompt budget. Raise it if your account's TPM allows. Also lowers the criteria cap below. |
| `FELIX_JUDGE_MAX_CHUNKS` | `6` | Max judge calls per seat per PR. Higher = better coverage on huge PRs, more CI minutes. |

### The acceptance criteria are capped

Everything in a judge prompt that isn't the diff is **written by the pull request under
review** — the criteria come from its body and the issues it links, the Tier 1 rows carry its
changed-file paths, and the failing-check output is the stdout of its own code. Left unbounded,
any one of them can push the prompt past the seat budget on its own, and Felix reports
`judge_error`.

So the non-diff regions are budgeted as fractions of the **smallest seat Felix ships** — the
strictest one, regardless of which vendor keys your repo holds, so adding a second key never
silently changes whether a PR is gradeable:

| Region | Share of the seat budget | On overflow |
| --- | --- | --- |
| Acceptance criteria | 40% (~40,800 chars) | ❌ **blocks** — `spec_too_large` |
| Failing-check output | 15% | ✂️ truncated, with a marker the judge can read |
| Tier 1 result rows | 5% | ✂️ truncated, with a marker the judge can read |

**Why criteria block instead of truncating.** The criteria are *the question being asked*.
Grading a subset and reporting the result as complete isn't a degradation, it's a bypass: an
author pushes the one criterion their code violates past the cutoff and collects a pass on the
survivors. Tier 1 output is *evidence*, so showing less of it is honest as long as the judge can
see that it happened.

The cap applies to the **merged** set, after linked issues are folded in — Felix fetches up to
ten, each with its own 65,536-char GitHub body, so a cap on the PR body alone would defend
nothing. It is deliberately tighter than the failure it prevents: a maxed-out body alone could
never break the judge, but it still leaves no room for the diff.

An honest PR has enormous headroom — ten linked issues carrying twenty ~100-char criteria each
lands at about half the cap. If you do hit it, the check names the criterion count, the
character count and the limit; split the PR so each part carries its own spec.

`spec_too_large` is `NOT VERIFIED`, not insufficiency, and is **not** exemptable — it is the one
state that is entirely author-caused *and* entirely author-fixable, so no repo can configure it
to pass. Measured end-to-end by `npm run test:induction`.

## Safety

Felix runs untrusted PR scripts. Baseline mitigations: no secrets injected into the sandbox,
hard per-command timeouts with process-group kill, and the policy half of `felix.config.json`
read from the base ref so a PR cannot choose the rules it is judged by.

### `isolation.mode: "docker"`

Opt-in container jail for every Tier 1 command: no network except install, memory/CPU/pid caps,
a non-root user, `--cap-drop ALL`, and a read-only root with only the mounted worktree and `/tmp`
writable.

**It is now fail-closed, and that is adopter-visible.** Three configurations that used to run
anyway now stop the build with an error naming the exact line to change:

| Config | Was | Now |
| --- | --- | --- |
| `mode` not exactly `"none"` or `"docker"` — e.g. `"Docker"` | ran on the **host**, no warning | hard error |
| a misspelled key — e.g. `{"Mode": "docker"}` | ignored, so `mode` stayed `"none"` | hard error |
| `mode: "docker"` **and** `drive.startCommand` set | drive booted the app on the **host**, outside the jail | hard error — pick one |
| `mode: "docker"` where the runner has no docker | install "failed" → INSUFFICIENT EVIDENCE, which **passes** a Required check | hard error, before any PR code runs |

If a repo is running one of these today it is not jailed, whatever its config says. The fix is
one line; the error message tells you which.

Docker mode also sets `HOME`, `XDG_CACHE_HOME`, `npm_config_cache`, `GOPATH` and `CARGO_HOME`
into the `/tmp` tmpfs. Without that, the read-only root left `HOME=/` and `npm ci` died on `mkdir '/.npm'` — so docker
mode had never once completed a Node install. That is measured, not assumed: `npm run test:jail`
runs a real install in a real container *and* runs the pre-fix shape as a control that must fail. Two consequences
worth knowing: a test that reads `HOME` sees `/tmp`, and the package caches now count against
`isolation.tmpfsSize` (default raised `512m` → `1g`; raise it further for a heavy install).

**Python note:** under `--read-only`, `pip install` into the image's global `site-packages` fails.
Use a venv inside the worktree — `python -m venv .venv && .venv/bin/pip install -r requirements.txt`.

Known gap: a jailed `drive` does not exist. It needs a container lifecycle with orphan cleanup,
and publishing a port would force `--network bridge` — handing untrusted code the runtime egress
the net-deny test steps withhold. Felix's own browser would still render attacker-served pages on
the host. Refusing the combination is honest; a half-jail would not be.

### Untrusted content in the judge prompt

Everything variable in a judge prompt is attacker-controlled: the PR title and acceptance
criteria come from a PR body anyone can write, the diff is the submission itself, and a failing
Tier 1 check contributes up to 4 KB of **the PR's own stdout**. So each of those is wrapped in
marker lines carrying a fixed boundary token, and the token is **stripped from the content
before it is wrapped** — content that cannot contain the token cannot close its own fence. The
section headings around the blocks stay unfenced, so the judge can always tell operator
structure from submitted data, and the response schema is the last thing it reads.

This matters most on the cheapest channel, not the obvious one. `lint`, `typecheck`, `crap` and
`deps` are all `hard:false` — failing one costs a PR nothing — so a PR gets a free, deterministic
write into the judge's context, positioned *above* the diff, simply by making its own linter
print something.

### What the sandbox and the deps check pass to git

`git worktree add` performs a checkout, and a checkout runs the repository's `post-checkout`
hook. Both `sandbox.js` and `deps.js` call it, and both now pass an **allowlisted, secret-free
environment** (`src/engine/util/env.js`) rather than inheriting Felix's — which holds
`GITHUB_TOKEN` and every judge key.

Hooks are neither tracked by git nor transferred by clone, so a PR cannot ship one; Felix's own
ordering is what supplies the write. The sandbox is created, **then** the PR's install/build/test
runs with write access to the parent clone's `.git`, **then** the deps check calls
`git worktree add` twice more. `scripts/probe-hook-env-leak.js` reproduces the leak against real
git and fails loudly if its own pre-fix control stops leaking.

The two `git fetch` calls deliberately keep the parent environment: they are the only networked
git calls, credentials ride in the environment on some setups, and fetch runs no checkout hook.

Not closed by this: `actions/checkout` defaults to `persist-credentials: true`, which leaves a
usable `GITHUB_TOKEN` in `.git/config` where the untrusted step can simply read it. Cleaning the
environment does not touch that — it needs a workflow change.

## Tests

```bash
npm test        # the offline unit tests, in 4 groups at once, + 23 golden judge cases, no network
npm run test:crap   # end-to-end: real c8 + escomplex prove the CRAP criteria
npm run test:live   # end-to-end: drives a real browser against a real app (needs `npm run browser:install`)
npm run test:jail   # end-to-end: a real npm install inside a real container (needs docker)
npm run test:hooks  # end-to-end: does `git worktree add` leak the env to a post-checkout hook?
```

`npm test` covers the pure/deterministic surface (config detection, spec parsing, the verdict
decision table, secret scanning, the CRAP fusion math, drive/page-load/flow grading).

`npm run test:crap` proves the CRAP check against the *real* toolchain, not mocks: it builds a
throwaway fixture, runs the actual suite under actual c8 coverage, measures complexity with the
actual escomplex, and asserts the three falsifiable criteria — an uncovered complexity-7
function flags with score **56**, the same function fully covered scores **7** (== its
complexity) and doesn't flag, and with the check disabled no coverage runs and no row appears.

`npm run test:live` proves the *driver* works, which unit tests structurally cannot: it boots a
real HTTP server with a real form and drives it in a real browser, asserting that a true
assertion passes **and that a false one actually fails**. A flow engine whose clicks silently
did nothing would pass every unit test while verifying nothing — the exact failure mode Felix
exists to catch. It also arms the module lock the way a real run does, and records the environment
of every process it starts to prove none of them was handed a token. It skips cleanly (exit 0)
when Playwright isn't installed, unless `FELIX_REQUIRE_BROWSER=1`, where a missing browser is a
failure (the `browser-checks` CI job sets it):

```bash
npm run browser:install
FELIX_REQUIRE_BROWSER=1 npm run test:live
```
