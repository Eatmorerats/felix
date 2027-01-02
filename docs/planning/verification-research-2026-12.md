# Better verification: what Lauren Tan does, what the evidence says, what Felix should take

_Researched 2026-12-19. Nothing here is built yet. The build list is in
[felix-v1.2-roadmap.md](./felix-v1.2-roadmap.md)._

## Short version

1. **Felix and Lauren Tan solve different halves of the same problem.** Her agents verify their own
   work by driving the real app. Felix is the independent check afterwards. Both are needed.
2. **Felix's weak spot is opinion standing in for proof.** On a bug spread across two places in a
   diff, the judge wrongly said "met" 85 times out of 598 (14.2%, gpt-4.1). More or smarter judges
   are not the best-supported fix. Running something that would fail if the criterion were false is.
3. **The cheapest strong upgrade is "fail first".** Run the PR's new tests against the old code. A
   test that passes there too has not proved the change did anything.
4. **Her auto-merge result does not transfer yet.** It rests on months of codebase rules, most of her
   tokens going to verification, and changes that are easy to undo. Payroll and money are not.

## 1. Lauren Tan (@poteto)

She works on Grok Bot at SpaceX's AI unit, is on the React Compiler core team, and wrote `pstack`,
an MIT-licensed set of agent skills.

| Source | What it is |
| --- | --- |
| [Masterclass video](https://youtu.be/kGXnNfmvhv4) (3h44m) | Compilation: a live workshop, then an interview from 52:27. From 1:54 the workshop repeats |
| [All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g) (17 min) | Her conference talk. **If you watch one, watch this** |
| [pstack source](https://github.com/cursor/plugins/tree/main/pstack) | Read at commit `37a77f7` (2026-12-18) |

Both transcripts are auto-generated captions, so treat wording as approximate. Times below are in the
masterclass unless marked "talk".

### What she actually does

| Practice | Where | Felix today |
| --- | --- | --- |
| Calls verification the most important skill: the agent runs the real app, not just the tests | 5:30, 1:06 | 🟡 Built (`drive`, `flows`), but opt-in |
| A **feature map**: one file per feature saying how to reach it, how to drive it, and what proves it works | 8:04, talk 10:10 | ❌ None |
| A fixed command-line tool for driving the app, so each agent does not reinvent it | 1:10 | 🟡 `flows` is a fixed verb table |
| Reviews **videos, screenshots and diagrams** instead of diffs | talk 9:48 | ❌ Text only |
| Every repeated correction becomes a hard CI rule, not another line of instructions | 42:00, talk 3:08 | ✅ Same belief: Tier 1 is deterministic |
| Verifier agents click around looking for regressions before a merge | 1:42 | ❌ None |
| Samples merged work and tightens the rules, rather than reading everything | 1:38 | 🟡 `scan-outcomes` and `metrics` exist |
| Model-checks risky flows (TLA+, Lean) and property-tests the UI | talk 10:50 | ❌ None |

Three rules in her skill files are worth adopting word for word in spirit:

- **A check you have never seen fail proves nothing.** Show it failing on a broken version first.
  ([create-formal-verification-skill](https://github.com/cursor/plugins/blob/main/pstack/skills/create-formal-verification-skill/SKILL.md))
- **A finding counts only if a run proves it.** Claims without a command and its output are dropped.
  ([interrogate](https://github.com/cursor/plugins/blob/main/pstack/skills/interrogate/SKILL.md))
- **Never weaken the journey to make it pass.** If a step cannot run, report that.
  ([create-verification-skill](https://github.com/cursor/plugins/blob/main/pstack/skills/create-verification-skill/SKILL.md))

### Read her numbers carefully

In the talk she reports 3,000 PRs of her own in a month, 11,000 for the team, and about 0.5% reverted.
These are self-reported; we found no independent check. A revert rate also counts only the bugs someone
noticed and chose to undo.

She names the limits herself: it took about six months of groundwork (talk 1:42), she has unlimited
tokens (45:00), and most of her tokens go to verification (talk 12:05). Asked about medical, legal or
financial work where a merge cannot be undone, she said she does not really have the answer (1:46).

## 2. What the research supports

We read the abstracts of the four papers in the first four rows directly; the rest were read by a
research agent. None of them measures our exact problem (a bug spanning two hunks), so "transfers" is
judgement.

| Finding | Measured on | Transfers to Felix? |
| --- | --- | --- |
| Generated tests used as a filter **doubled the precision** of a coding agent's fixes ([SWT-Bench](https://arxiv.org/abs/2406.12952)) | Real GitHub issues, Python | ✅ Strong |
| Stronger tests exposed **345 wrong patches** that had been marked as passing ([UTBoost](https://arxiv.org/abs/2506.09289)) | SWE-bench | ✅ Strong: "tests pass" is not enough |
| **Nine judges carried about two votes' worth** of information, because they make the same mistakes ([Kohli](https://arxiv.org/abs/2605.29800)) | Language inference, not code | 🟡 A warning against adding judges |
| A judge that **commits to its own answer first** cut false passes from 0.719 to 0.012 ([Zhou](https://arxiv.org/abs/2607.05904)) | School maths; pattern repeated in code selection | 🟡 Promising, must be measured here |
| Mutation testing on changed lines only is practical at scale ([Google](https://arxiv.org/abs/2102.11378)) | Google code review | 🟡 Good for "do these tests bite?" |
| 56% of bug reports from an agent writing property tests were valid ([Anthropic](https://arxiv.org/abs/2510.09907), vendor-authored) | 100 Python packages | 🟡 Useful, but noisy |

### Correction to our own v1.1 roadmap

The v1.1 roadmap cited the Zhou paper as evidence for **refute-first** grading ("argue why it is not
met"). That is not what it tested. The thing that worked was the judge **writing its own answer before
seeing the candidate**. Felix's `adversarial` mode is therefore not backed by that paper. It may still
help, but that is unmeasured.

## 3. Other tools: what to borrow

| Tool | Verdict | Why |
| --- | --- | --- |
| [.NET MAUI `verify-tests-fail-without-fix`](https://github.com/dotnet/maui/blob/main/.github/skills/verify-tests-fail-without-fix/SKILL.md) (Microsoft) | ✅ Borrow the idea | The "fail first" check in production use. Errors and timeouts count as blocked, never as a pass |
| [Expo Agentic CI](https://docs.expo.dev/agentic-workflows/agentic-ci/) | ✅ Borrow the idea | Uploads screenshots and a report even on failure, with tokens removed from the agent step |
| [Playwright](https://github.com/microsoft/playwright) traces, screenshots, video | ✅ Use | Felix already drives it |
| [StrykerJS](https://stryker-mutator.io/docs/stryker-js/incremental/) | 🟡 Later, optional | Mutation testing for Node. Run time is the risk |
| Playwright's "healer" agent | ❌ Skip | It edits failing tests until they pass, which is exactly what Felix exists to prevent |
| Agent-written PR self-tests (Copilot, Devin, Cursor) | ❌ Not a substitute | Good evidence, but the author is grading their own work |

Cursor's docs say its PR screenshots sit at unguessable links that need no login. Felix should use
private GitHub Actions artifacts instead, because app screenshots can contain personal data.

We found no mature tool that combines Felix's three parts: a human-written spec, executed evidence, and
an independent judge. The search was broad, not exhaustive.

## 4. What Felix should not copy

- **Auto-merge.** Not until misses are measured, and never for money, tax or data-loss changes.
- **More judges as the main fix.** The evidence points at shared blind spots.
- **Anything that repairs the code or test it is grading.** A verifier that edits the exam is not one.
- **All of pstack.** It is built around Cursor and a large token budget. Borrow ideas, not the bundle.
- **Formal verification, for now.** Worth trying later on one narrow promise, such as "a pay run can
  never be submitted twice".

## 5. Not verified

- Her posts on X would not open, so nothing here relies on them.
- The "7 layers" list in some write-ups could not be traced to her. Her own talk shows four: codebase,
  static checks, verification, prose.
- The Cursor, Devin, Greptile and Copilot entries come from search summaries of their docs.
