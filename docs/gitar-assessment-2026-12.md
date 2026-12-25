# Gitar (Sonar): what fits Felix

December 2026. Source: [Hands-on Gitar: An AI Code Verification Agent for Your CI](https://www.youtube.com/watch?v=d9EXwn1Eshs),
Taylor Luttrell-Williams, Sonar, AI Engineer (44 min). Read from YouTube's auto-generated transcript, so treat the
wording as approximate. The verdict below was attacked by a second model before it was written down, and the
claims it rests on were checked against this repo.

## What Gitar is

An AI code reviewer installed as a GitHub app. It reads the change, its comments, the PR description and the CI
logs, then posts findings on the pull request. Shown in the workshop:

| Shown | What happened |
| --- | --- |
| Out-of-the-box review | Caught a bug the tests passed: a buyer could transfer tickets, cancel, get a refund, and leave the new holder with a dead ticket |
| Plain-English context files | A short "all-in pricing" rule ("checkout must never charge more than the listed price") steered the review |
| Rules as triggers | "When pricing code changes, post a Price display check table" on the PR |
| CI failure diagnosis | Explained a failing test in plain words (a QR ticket could be scanned twice) |
| Fix and merge | Comment `gitar fix`, or turn on auto-apply and auto-merge so it fixes and merges once CI is green |
| Described only (paid tier) | Checks against a Jira or Linear ticket, "knowledge" that learns from reviewer replies weighted by seniority, cross-repo and cross-PR clash checks, a security feature |

The speaker's own caution: AI review should sit alongside rule-based checks, not replace them.

## Verdict: do not adopt it. Take one idea, sharpen two that are already planned

**Not adopting.** It is a second tool that reads the change and gives an opinion. Felix's job is the other half:
run the change and prove things. A diff reader is already in place where it matters. Its fix-and-merge mode is
optional, but it is the mode the product is built around, and it is on Felix's "Not planned" list for a reason.

**"Knowledge" that learns from replies is risky with a shared login.** When agents reply to a reviewer under the
owner's own account, a tool that learns from replies learns the agents' preferences as the owner's. This applies to
any reviewer with that feature, not just Gitar.

### Take: check the change against today's base, not only the PR as opened

The idea behind Gitar's cross-PR check is real for an owner who runs many agent sessions at once: two PRs can each
pass alone and break together. Testing every pair grows with the square of open PRs. The cheaper version is enough:

- **Felix today tests the PR head** (`refs/pull/N/head`, `src/engine/sandbox.js:49`), not the PR merged into the
  current base. A PR verified on Monday is not re-checked after another PR lands on Tuesday.
- Build: verify the merge result, and after any merge to the base, mark the other open Felix verdicts as stale
  ("checked against an older base") on the report card until they are re-run.

Size: small to medium. Fits build-order step 3 (the report card) for the stale label, step 4 for the merged run.

### Sharpen: standing rules (already limit 4 in the [verification plan](autonomous-verification-plan.md))

Gitar's "all-in pricing" file shows the right **form**: a few plain-English sentences the owner can write without
reading code. Three corrections to how it should work in Felix:

1. **Run every rule on every change.** Do not trigger rules from the feature map: the map may add checks, never be
   the reason one is skipped, and it cannot place about 1 change in 7.
2. **A rule is only proof once it is an executed check** that has been shown to fail on a planted bug. Until then
   the report card labels it "only an AI's opinion". So in practice a rule is a test the owner authored in English.
3. **Changing a rule file is a RED change.** Agents will draft rules and today they can push through the owner's
   login, so "read the rules from the base branch" is a promise until the separate agent login exists.

Rules only catch what someone thought to write. The transfer-refund bug in the demo was caught by plain review,
not by a rule, which is one reason to keep a diff reader alongside Felix.

### Sharpen: the report card shows fixed lines, never trigger-only sections

A section that appears only "when pricing changes" is invisible when it fails to appear. The report card keeps
fixed lines with executed values (for example the answer-key line on every change), never a table an AI filled in.

## Not taking

- Auto-fix and auto-merge: Felix never fixes what it grades, and RED changes are never automatic.
- Learning from reviewer replies, for the shared-login reason above.
- Cross-repo analysis and the security feature: no current need.
- CI failure triage: useful for the agent that fixes CI, not for Felix's verdict.
