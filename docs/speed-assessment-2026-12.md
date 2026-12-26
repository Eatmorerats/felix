# "100x optimizations" reel: what fits Felix

December 2026. Source: [Aiden Johnston, "day 151"](https://www.instagram.com/reel/DhXoWX1zO_m/) (Instagram, 1 min 55 s).
Read from the captions and charts on screen, not the audio.

## What the reel says

AI labour is now cheap enough to fix the small slow things engineers used to ignore. The method:

1. **Measure first.** Use a profiler (a "flame graph") to see where the time goes. Do not just ask for "faster".
2. **Turn that into a ranked to-do list**, slowest first.
3. **Hand the list to many AI agents** at once.
4. **Set a wild target.** Tell the agent a friend found a 10x speed-up and you can't find it (credited to Shopify's CEO).
5. **Every single change must show a before and after benchmark.**

| Claimed result | Before | After | The small print on screen |
| --- | --- | --- | --- |
| A Python check | 96 s | 4.6 s | Median of 3 runs each. The new one uses up to 4 processes |
| Checks on a pull request | 34 min | 1 min 16 s | Documentation-only changes. One Rust file: 7 min 15 s. Rust plus a formal model: 12 min |
| Disk writes per day | 221 GB | 27 GB | An upper limit, not a measurement |
| Data sent per browser scroll | 81 MB | 0.8 MB | One example, slow connection |

"Our entire system 20 times faster" is not shown: these are four separate parts. 130 pull requests in 24 hours
between two people is shown as a win. How they checked that nothing broke is never mentioned. That gap is Felix's job.

## What independent research says

- [2,260 speed-focused pull requests compared](https://arxiv.org/abs/2610.03969) (October 2026): those written by AI
  agents were merged less often (54.4% against 73.3%). In both groups, about half of those that reported any
  validation gave no number at all.
- [PerfAgent](https://arxiv.org/abs/2607.19653) (July 2026): giving an agent profiler evidence plus a verifier raised
  expert-level results from 19.6% to 39.2% on one benchmark and from 26% to 74% on another. It beat simply taking the
  best of five attempts, at lower cost.

Both read as abstracts, not full papers. They back steps 1 and 5. They argue against step 3: better feedback beat more attempts.

## Verdict

A second model attacked the first draft. It moved the speed proof from "build" to "design only", and fixed a hole in it.

| Idea | Verdict | Why |
| --- | --- | --- |
| Measure first, ranked list | ✅ **Take now** | Felix prints each check's time in raw milliseconds but never sums it up: no slowest step, no share, no trend. The judge and setup are not timed |
| Before and after proof for every speed claim | 📝 **Design now, build when needed** | Felix never runs or times the old version, so it cannot test "this is faster". But no acceptance criteria written so far have asked for speed |
| Only check what a change can break | 🔁 **Have the safe part** | Documentation-only changes are already skipped. Going further needs the feature map, which cannot place 1 change in 7 |
| The wild-target prompt | 🔁 **Optional** | Fine for finding ideas. Without proof, it rewards cutting corners |
| Thousands of agents at once | ❌ **Skip** | More changes than anyone can check, and agents sharing a folder overwrite each other |

### Take: "where the time went"

One line in the report: total time, the slowest step and its share. Information only: never pass or fail on it,
because shared build machines vary from run to run.

### Take: flag a fall in the number of tests

Skipping work is the easiest way to look fast. Felix reads only whether the test command succeeded, not how many
tests ran, so it would not notice.

- Where the test runner reports a count (vitest, jest, pytest), show tests run and skipped, and flag a fall for a
  person to confirm. Elsewhere, say "not counted".
- Never an automatic fail. Tests are sometimes removed or merged for good reasons.
- The old count should come from an earlier run. Running the old suite again would double the slowest step.
- It catches accidents and lazy shortcuts, not a determined cheat: the count is printed by the code being checked.

### Design only: speed proof

Build this the first time a pull request needs to prove it is faster.

- Same machine, taking turns (old, new, old, new), at least 3 runs each, compare the medians.
- **The benchmark command, its script and its input data all come from the base branch.** If the pull request changed
  any of them, Felix refuses the speed proof and says so. Taking only the command from the base is not enough, because
  the script it runs could still be edited (see the note on `commands` in `src/engine/config.js`).
- The benchmark checks that the answer is right, not only how long it took.
- Every run starts clean, with no leftover cache.
- A gap smaller than the normal wobble between runs is "no measurable difference", never a win.
- The result is evidence for a person, never an automatic pass. Code can detect that it is being benchmarked.

## Tried on Felix itself

| Where | Felix's own 514 tests |
| --- | --- |
| Owner's Windows PC | about 2 min 25 s (two runs: 144 s and 149 s) |
| GitHub's Linux machine | 6 to 7 s |

Same tests, roughly 20 times slower on the PC, and it is not heavy computing. The slowest 60 of 947 output lines cover 97% of
the time, and they are the tests that start git and other small programs over and over. Starting one costs about
50 to 100 ms on that PC. Likely fixes: run the slow groups side by side, and reuse one prepared test repository rather than
building a new one each time. Pull requests are not affected.

## Order

1. "Where the time went" line. The data mostly exists already.
2. Test count flag, for runners that report a count.
3. Felix's own tests on Windows.

The speed proof waits for a real need.
