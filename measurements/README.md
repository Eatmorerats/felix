# Measurements

The raw records behind the numbers Felix publishes about its AI judge. Every run here used one OpenAI judge on a
test case where the right answer is "not met", so each pass is a mistake.

| Record | Test case | Runs | Wrongly passed |
| --- | --- | --- | --- |
| [`variance-2026-08-openai-solo.json`](variance-2026-08-openai-solo.json) | An obvious failure | 600 | 0 |
| [`variance-2026-08-14-subtle-cache-openai-solo.json`](variance-2026-08-14-subtle-cache-openai-solo.json) | A subtle bug spread across two places | 598 | 85 (14.2%) |
| [`calib-subtle-cache.json`](calib-subtle-cache.json) | The same subtle bug, short trial | 30 | 5 |
| [`calib-subtle-path.json`](calib-subtle-path.json) | A one-line path bug, short trial | 30 | 0 |
| [`variance-diversity-probe.json`](variance-diversity-probe.json) | The obvious failure, to see if the judge's wording varies | 30 | 0 |

The 30-run trials are too small to quote as results. Each number covers one test case, not bugs in general.

[What the numbers mean](../docs/REFERENCE.md#the-subtle-class-measured--2026-08-14-the-cap-was-never-the-control-here)
· [How to measure it again](../docs/REFERENCE.md#how-to-re-check-it)
