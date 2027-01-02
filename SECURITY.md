# Security

## Report a problem privately

Use [**Report a vulnerability**](https://github.com/Eatmorerats/felix/security/advisories/new). Please don't open
a public issue. Say which version you use, what happens, and how to make it happen again.

Felix is looked after by one person, so there is no promised reply time.

## Which versions get fixes

The newest release, which is what `@v1` points at, and `main`.

## Before you use it on a public repository

Felix runs code from pull requests, and anyone can open a pull request on a public repository.

- By default that code runs directly on the GitHub runner. Felix doesn't hand it your keys, but it isn't a sealed box.
- [Docker mode](docs/REFERENCE.md#isolationmode-docker) adds a container with no network except during install.
- `actions/checkout` leaves a GitHub token on disk unless you set `persist-credentials: false`.
- The AI judge reads text from the pull request, which could try to talk it round. Felix fences that text off, and
  a failed build or test still can't be argued into a pass. The judge can still be wrong.

The [safety notes](docs/REFERENCE.md#safety) have the detail and the known gaps.
