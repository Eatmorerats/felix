# Contributing to Felix

Problems, questions and ideas are welcome as [issues](https://github.com/Eatmorerats/felix/issues/new/choose).
You don't need to write code to help.

**The most useful report is a wrong verdict:** Felix passed something broken, or failed something that was fine.

Issues here are public. Leave out keys, private code and anything you can't share. For a security problem,
follow [SECURITY.md](SECURITY.md) instead.

## Changing the code

You need Node 22 and git.

```bash
git clone https://github.com/Eatmorerats/felix.git
cd felix
npm ci
npm test
```

`npm test` needs no API key and makes no network calls. The [other tests](docs/REFERENCE.md#tests) need a browser
or Docker, and GitHub runs the main ones on every pull request.

1. **Write the acceptance criteria first**, in `.felix/criteria/<branch>.md`. Each one should be something
   another person could prove wrong.
2. Make the change, with a test that fails without it.
3. Run `npm test`.
4. Open a pull request and paste the criteria in unchanged. Say what you did not check.

The [architecture overview](docs/REFERENCE.md#architecture-at-a-glance) shows which file does what.

## Rules that don't bend

- Fixed rules decide the verdict, never the AI.
- No Anthropic judge. Felix was built to check code written by Claude.
- Anything that wasn't checked is reported as not checked.
- Don't loosen a check, or edit the criteria, to get a pass.
- Claims about accuracy need a measurement, including the unflattering ones. Records live in
  [`measurements/`](measurements/README.md).
