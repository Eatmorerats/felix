# Feature maps: which features does a change hit?

_Assessed 2026-12-19. Prototype only; nothing is built into Felix. Build item: V4 in
[felix-v1.2-roadmap.md](./felix-v1.2-roadmap.md)._

## Verdict

**Worth building, as a pointer and not as a gate.** Tested on 20 real merged PRs, an automatic map found
most of the features a change affected, but it over-warned and could not place about 1 change in 7.

## Two different maps share this name

| | Lauren Tan's feature map | An impact map |
| --- | --- | --- |
| Question | How do I use and prove this feature? | This code changed. Which features could break? |
| Made by | Agents, who also keep it current | Generated from the code |
| Contains code paths? | **No, on purpose.** Her template says to keep implementation details out | Yes, that is the point |

Felix needs both, joined by the feature's name: the impact map picks *which* features to check, and her
map says *how* to check them. Her format is in
[pstack](https://github.com/cursor/plugins/tree/main/pstack/skills/create-verification-skill/references/feature-map-example).

We found no ready-made tool that goes from a changed file to a user-facing feature. Existing tools link
code to code ([dependency-cruiser](https://github.com/sverweij/dependency-cruiser)) or code to tests
([Vitest `related`](https://vitest.dev/guide/cli.html)).

## What we measured

One private React + Express app: 20 features, 158 API endpoints, and the last 20 merged PRs that changed
its code.

| Approach | Median features flagged per PR | PRs flagging more than 10 |
| --- | --- | --- |
| By file, following every import | 19 of 20 | 18 of 20 |
| By file, route and handler files only | 15.5 of 20 | 11 of 20 |
| **By function** | **8.5 of 20** | **9 of 20** |

Mapping by file is close to useless on the server, because shared code connects everything. By function
is better. On 8 of those PRs, compared with a list of affected features written beforehand:

- ✅ **Found 24 of 26** affected features.
- ⚠️ **41 false alarms**, so roughly 6 in 10 of its warnings were wrong. Two PRs caused 29 of them,
  through shared helpers such as input validation and email.
- ❌ **14.3% of changed code (117 of 818 pieces) could not be placed at all.** Webhooks, sign-in refresh
  and reminder emails were among them.

**Limits:** one app and 8 graded PRs. An AI agent wrote the expected lists from PR titles and file
summaries, and nobody independent has checked them. Treat the accuracy figures as rough.

Joining the frontend to the server went well: all 142 calls in the API wrapper matched an endpoint. That
app sends nearly all calls through one file. An app that does not will match less.

## Recommended design

**1. A short list, checked by a person.** 10 to 20 features, one file each, in the app's repo: name, how
a user reaches it, what proves it works, and its starting points in the code (pages, endpoints,
**webhooks and scheduled jobs**). The last two are where the prototype was weakest.

**2. Links generated from the code on every run.** Never saved and edited by hand, because hand-kept maps
go stale.

**3. Four plain answers on each PR:**

| Label | Meaning | What Felix does |
| --- | --- | --- |
| 🎯 `DIRECT` | The feature's own code changed | Run its checks |
| 🔗 `SHARED` | Reached only through a shared helper | List it; run its checks if cheap |
| 🧱 `CORE` | Code under everything, such as settings or access control | Run all checks |
| ❔ `UNPLACED` | The map does not know | Say so, and run all checks |

Splitting `DIRECT` from `SHARED` should remove many of the false alarms. **That is untested**, and is the
first thing to measure.

**4. A check that keeps the list honest.** Fail when a listed starting point no longer exists, and warn
when a new page or endpoint belongs to no feature.

## Rules

- **The map may add checks. It must never be the reason a check was skipped.** With 1 change in 7
  unplaced, skipping on its word would hide real breakage.
- Advisory only. It does not change a verdict.
- `UNPLACED` is always shown. A silent miss is worse than a noisy warning.

## A second use: finding untested features

Listing features beside their browser tests shows what has no test at all. That needs only the list, not
the generated links, so it is useful from day one.
