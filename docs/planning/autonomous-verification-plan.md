# Verification without a code reader

_Plan v2, 2026-12-19. What has been built since is in [HANDOFF.md](../HANDOFF.md). It sits on top of
[felix-v1.2-roadmap.md](./felix-v1.2-roadmap.md). Version 1 was attacked by a second AI model and
rejected; [what changed](#what-version-1-got-wrong) is at the end._

**The problem.** Felix's README names human review as the backstop for subtle bugs. The owner here reads
plain English, screens and numbers, but not code. That backstop does not exist, so this plan never relies
on it.

**Three principles**

1. The owner judges results, never code, and is only asked things they can really answer.
2. At least one check must come from **outside the AI**. An AI agreeing with another AI is not proof.
3. A rule that matters is a **lock**, not an instruction. If an agent could ignore it, it is not a control.

## The limits, and what covers each

| # | Limit | What covers it | What is still left |
| --- | --- | --- | --- |
| 1 | The AI judge misses subtle bugs: 1 in 7 on the one case measured, with one model | Opinion alone never passes a risky change. Something must run | Bugs nobody wrote a check for |
| 2 | The same AI writes the code, the tests and the expected answers | An **outside answer key** for anything with a right answer. Fail-first check. Breaking the code on purpose to see if tests notice | Areas with no outside answer |
| 3 | Tests often run against a pretend database | The report says which kind ran. Privacy and access checks count only on a real test database with two separate customers | Live data still differs |
| 4 | The written criteria can miss something | Standing rules checked on every change. A second AI model asks "what is missing?" | Cases nobody imagined |
| 5 | The feature map cannot place 1 change in 7 | Unplaced is treated as high risk, and everything is checked | Slower runs |
| 6 | A check can be skipped quietly and still show VERIFIED. **True today** for browser checks | Skipped is never passed. The number of tests may not drop without being reported | None known once built |
| 7 | Some things cannot be undone: money sent, an email sent, data deleted | Always the owner's decision | The owner's time |
| 8 | Nobody checks Felix | Planted-bug drills, with some bugs taken from real past mistakes | Bugs unlike the planted ones |

## The four locks

1. **A separate login for agents** that cannot merge to the live branch or release. If agents share the
   owner's login, the owner's "yes" is only a promise.
2. **A protected live branch.** On private repos this needs a paid GitHub plan.
3. **Releases start only from the owner's login.**
4. **A locked answer key.** Agents can read it and run it, but cannot change it.

## The outside answer key

For a payroll or tax app, the right answers already exist: the government's own payroll calculator.

- The owner, or someone they trust, types 30 to 50 sample pay cheques into it and records the results.
- Every change must match them to the cent, or say exactly which one does not.
- Redo it whenever the rates change, normally January and July.
- Each pay run must also agree with itself: pay stubs, amount owed to the government and year-to-date
  totals must add up.

No code reading is needed, and this is the only proof in the plan that no AI produced. Other apps need
their own version: a bank statement, a filed return, a spreadsheet already trusted.

## Three lanes

Fixed rules decide the lane, read from the live branch so a change cannot edit its own.

| Lane | What is in it | Proof needed | Who says yes |
| --- | --- | --- | --- |
| 🟢 GREEN, low risk | Only changes to wording, in a short list of approved files | Tests pass, page opens, before and after pictures | Owner, for now |
| 🟡 YELLOW, normal | Features that do not touch anything in RED | All of green, every criterion proven by running, fail-first check | Owner |
| 🔴 RED, high risk | Money, tax, sign-in, personal data, database changes, sending email, legal text, Felix or test settings, **anything unplaced** | All of yellow, the answer key, the broken-on-purpose check, real-database privacy check, a tested way back | Owner, always |

When unsure, it is RED.

## The report card

One screen, no code. **Felix writes it, never the agent that wrote the change.**

```
WHAT CHANGES FOR CUSTOMERS   Employers can download a remittance summary as a PDF.
LANE                         RED (money)
ANSWER KEY                   40 of 40 match to the cent
PROVEN, REAL DATABASE        3    An employee cannot open an employer's PDF   [picture]
PROVEN, PRETEND DATABASE     1    Works when there are no pay runs yet
ONLY AN AI'S OPINION         1    Wording matches the CRA form
NOT CHECKED                  Printing from a phone
COULD ALSO AFFECT            Payroll history (shared code): checked, fine
CAN IT BE UNDONE?            Yes, until the first PDF is sent
CHECK ONE THING YOURSELF     Open the test site, employer "Maple". Is the total $1,204.16?
YOUR DECISION                Yes / No / Ask
```

RED cards carry **no recommendation**, because an owner who always sees "approve" stops reading. They ask
for one small check the owner can do. Every label is a word, never only a colour.

## Who does what

| Runs without the owner | Needs the owner |
| --- | --- |
| Drafting criteria, code and tests | Saying what they want, in plain English |
| Running, fixing and re-running (5 tries at most) | Filling in the answer key |
| Opening the pull request; Felix writes the card | Saying yes to a release |
| After-release checks and alerts | Passwords, keys and paid plans |
| Planted-bug drills and the weekly scorecard | |

After 5 failed tries it stops and explains in plain English. It never loosens a check to get through.

## When can more become automatic?

Not on a count of clean reports. Twenty in a row still allows a failure rate near 14%. Instead:

- **GREEN** can release itself once the lane rules have been replayed over every past change in that repo
  with **no risky change filed as GREEN**, and the four locks are on.
- **YELLOW** is not considered until the app has been through one full year-end.
- **RED** is never automatic.

## Build order

1. The four locks.
2. The answer key, with the pay-run adds-up check.
3. The Felix-written report card, including "skipped is not passed" and real or pretend database.
4. Browser checks that really run, then fail-first.
5. The feature list, then the lanes.
6. Drills and the weekly scorecard.

Until step 5, every change is treated as RED.

## What version 1 got wrong

- It asked the owner to approve worked examples written by an AI, which they could not really judge.
- It relied on promises where locks were needed.
- It let the author of a change produce its own proof.
- It filed unplaced changes one lane too low.
- It used 20 clean reports and 60 quiet days as proof of safety. They prove little.
