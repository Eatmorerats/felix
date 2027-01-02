<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
    <img src="docs/assets/hero-light.svg" alt="Felix runs the pull request, then tells you what it proved, what is only an AI's opinion, and what was not checked." width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/Eatmorerats/felix/actions/workflows/test.yml"><img src="https://github.com/Eatmorerats/felix/actions/workflows/test.yml/badge.svg?branch=main" alt="Test status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0f1b2d" alt="MIT license"></a>
  <a href="action.yml"><img src="https://img.shields.io/badge/GitHub_Action-v1-0f1b2d" alt="GitHub Action v1"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#what-it-gets-wrong">What it gets wrong</a> ·
  <a href="docs/REFERENCE.md">Full reference</a>
</p>

Most AI reviewers read your change and give an opinion. **Felix runs it.** It installs the project,
builds it and runs the tests. Then it checks the result against acceptance criteria a person wrote.

If AI wrote the code, the same AI shouldn't sign it off. Felix uses OpenAI or Google Gemini as its judge
and refuses to run with an Anthropic one, because it was built to check code written by Claude.

## What you get

A comment on the pull request that keeps proof and opinion apart:

> **Felix: ❌ NOT VERIFIED**
>
> - ✅ **Proven by running:** the dependencies installed; the build succeeded; the project's own tests passed.
> - 🧠 **Only an AI's opinion:** criteria 1 and 2 are met, and criterion 3 is NOT met.
> - ⚠️ **Not checked:** page `/` was not opened in a browser.

This layout is on `main`. The `v1` release runs the core checks and shows them as tables instead.
The [change list](CHANGELOG.md#not-released-yet) says what else is waiting, and how to try it early.

| Verdict | What it means |
| --- | --- |
| ✅ `VERIFIED` | Every hard check passed and every criterion was judged met. |
| ❌ `NOT VERIFIED` | A check failed, or a criterion was not met. |
| ⚠️ `INSUFFICIENT EVIDENCE` | No criteria, a broken install, or no judge. Felix won't guess. |
| ⏭️ `SKIPPED` | Only docs, images or similar files changed. |

## How it works

```mermaid
flowchart LR
  A["A person writes<br/>acceptance criteria"] --> B["Felix installs, builds<br/>and tests the change"]
  B --> C["A judge from another<br/>AI family grades each criterion"]
  C --> D["Fixed rules<br/>decide the verdict"]
  D --> E["A report on<br/>the pull request"]
```

The verdict comes from fixed rules, not from the AI. A failed build or test can't be argued into a pass.

## Quick start

**1.** Add an `OPENAI_API_KEY` secret to your repository.

**2.** Create `.github/workflows/felix.yml`:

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
      - uses: Eatmorerats/felix@v1
        with:
          openai-api-key: ${{ secrets.OPENAI_API_KEY }}
```

**3.** Put criteria someone could prove wrong in the pull request description:

```markdown
## Acceptance criteria
- [ ] POST /api/invoices returns 201 with the new invoice id
- [ ] A negative amount returns 400 and saves nothing
```

Felix detects Node/TypeScript, Python, Go and Rust projects. Anything else needs a short
[config file](docs/REFERENCE.md#configuration).

## What it gets wrong

Felix is a second reviewer, not a replacement for one. These numbers were measured on its AI judge:

| Test | Runs | Wrongly passed |
| --- | --- | --- |
| An obvious failure | 600 | **0** |
| A subtle bug spread across two places | 598 | **85, about 1 in 7** |

- **Keep a human reading.** `VERIFIED` is evidence, not permission to skip the review.
- **It's only as good as your criteria.** Vague criteria give you a meaningless verdict.
- **It runs code from pull requests.** Read the [safety notes](docs/REFERENCE.md#safety) before using it on a public repository.
- **The judge costs money.** It uses your own API key on every pull request that isn't a draft.

[How this was measured](docs/REFERENCE.md#the-subtle-class-measured--2026-08-14-the-cap-was-never-the-control-here)

## Go further

| I want to | Read |
| --- | --- |
| Check my work before opening a pull request | [Pre-flight](docs/REFERENCE.md#pre-flight-run-felix-before-the-pr-exists) |
| Open the app and click through it | [Driving the app](docs/REFERENCE.md#driving-the-app-opt-in) and [flows](docs/REFERENCE.md#interaction-flows-opt-in) |
| Make Felix a required check | [Configuration](docs/REFERENCE.md#configuration) |
| Handle very large pull requests | [Large PRs and rate limits](docs/REFERENCE.md#large-prs-and-rate-limits) |
| See what changed, and what is coming in the next release | [Change list](CHANGELOG.md) |
| Report a wrong verdict, or work on Felix itself | [Contributing](CONTRIBUTING.md) |
| Report a security problem privately | [Security](SECURITY.md) |

The reference describes the `main` branch, which can be ahead of the `v1` release.

## License

[MIT](LICENSE)
