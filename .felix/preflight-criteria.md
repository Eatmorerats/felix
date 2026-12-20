# Browser checks that really run, and a report card in plain English

Roadmap item V0, plus the first version of the report card.

The criteria Felix grades this working tree against, before the PR exists. Copy the section below
into the PR description unchanged: pre-flight prints the fingerprint so you can confirm the two
match, and CI pins whatever the PR body says.

## Acceptance criteria

- [ ] When the base branch's config turns on page loads or flows, `action.yml` installs Playwright
      and Chromium in a step that comes before "Run Felix" and is given no token, judge key or
      Supabase key. When the base config turns on neither, the install step is skipped.
- [ ] A CI job drives a real Chromium with the module lock armed: a configured page load and a
      configured flow both run and pass on a working page, a blank page fails, and the browser
      process is started without Felix's tokens or keys in its environment.
- [ ] If any configured page load or flow ends with no pass or fail result (no browser, the browser
      would not start, the app did not start, or no start command is set), the verdict is never
      VERIFIED. When everything else passes, it is NOT VERIFIED with its own cause, and that cause
      is not retryable by a pre-flight loop. Draft and docs-only PRs are still SKIPPED.
- [ ] In that case the first line of the PR comment and the check-run title both say, in words, how
      many configured checks did not run.
- [ ] The PR comment opens with a summary, above any table, with a labelled line for each of:
      proven by running, only an AI's opinion, and not checked. A criterion that only the judge
      graded is counted under AI's opinion and never under proven by running.
- [ ] The summary contains no text supplied by the PR author. Tests render a PR with hostile
      criteria, file names, test output and judge reasons, and find none of that text in the
      summary; criteria are referred to by number.
- [ ] For a repo that configures no page loads or flows, the verdict and its cause are the same as
      before for the same inputs. The README no longer says a missing browser is a soft skip, and
      `npm test` passes.
