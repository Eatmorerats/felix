# The review desk

One queue and one count for every AI reviewer, across every repo and every agent session.

`felix desk` looks at each open pull request every 10 minutes and does one of these:

| It does | When |
| --- | --- |
| Nothing | Draft, fork, or documents only |
| Waits | New push, Felix still running, a reviewer is answering, or CodeRabbit frees up within the hour |
| Asks one reviewer | Felix has finished and no check is failing |
| Flags it for you | A check failed, Felix is stuck, a sensitive PR cannot get two reviewers, the PR has used its reviews, or no free review is left |

Order: **CodeRabbit, then Codex, then Greptile.** Pull requests touching `sensitiveGlobs` go first and
need two different reviewers. Each PR gets two requests at most, or four if sensitive.

## Rules it keeps

- **A green check is not a review.** Only a review of the latest commit, or the reviewer's own comment,
  counts. Until then the PR's "Felix review desk" status says "Not reviewed yet".
- **It never pays.** It has no command that spends credits. Also switch off paid overage inside each
  service, because the desk cannot control reviews that a service starts by itself.
- **It never runs pull request code,** and it refuses to run inside GitHub Actions.
- **Watch-only is the default.** Without `--live` it sends nothing to GitHub.

## Set up

1. **Switch off automatic reviews**, so the desk is the only thing asking.
   - CodeRabbit: `reviews.auto_review.enabled: false` in `.coderabbit.yaml`. Do this last, on the day
     you add `--live`; before that, nothing would ask for reviews.
   - Codex: leave "Automatic review" off for the repo.
   - Greptile: `"autoReview": []` in `greptile.json`.
2. **Create a token.** GitHub, Settings, Developer settings, Fine-grained tokens. Choose only the repos
   the desk covers. Permissions: Pull requests **read and write**, Issues **read and write**, Commit
   statuses **read and write**, Checks **read**, Contents **read**. It must belong to a person, because
   CodeRabbit appears to ignore requests from bots.
3. **Install it** on the private machine:

   ```bash
   git clone https://github.com/Eatmorerats/felix ~/felix && cd ~/felix && npm ci
   mkdir -p ~/.config/felix-desk && cp examples/desk/desk.config.json ~/.config/felix-desk/
   install -m 600 /dev/null ~/.config/felix-desk/env
   nano ~/.config/felix-desk/env     # one line: DESK_GITHUB_TOKEN=...
   nano ~/.config/felix-desk/desk.config.json
   # Fill in this machine's user, Node path and report folder (change OUT to any folder you like)
   OUT="$HOME/felix-desk-reports"; mkdir -p "$OUT"
   for f in service timer; do
     sed -e "s|@USER@|$USER|g; s|@HOME@|$HOME|g; s|@NODE@|$(command -v node)|g; s|@OUT@|$OUT|g" \
       examples/desk/felix-review-desk.$f | sudo tee /etc/systemd/system/felix-review-desk.$f >/dev/null
   done
   sudo systemctl daemon-reload && sudo systemctl enable --now felix-review-desk.timer
   ```

4. **Read `review-desk.md`** in the `--out` folder for a week. It shows what the desk would have asked.
5. **Go live:** add `--live` to `ExecStart`, then `sudo systemctl daemon-reload`.

Keep the real config off this public repo: it lists private repo names.

## Not yet proven

Test each of these on one PR before going live.

- Whether Codex and Greptile accept a request posted through the API with a personal token.
- How Codex answers when it finds nothing. If it only adds a reaction and no comment, the desk will
  record "no answer" and move on to the next reviewer.
- The exact wording each service uses at its limit. Matching is in `LIMIT_RE` in `src/engine/desk.js`.
- The Codex weekly limit of 15 is a guess. OpenAI does not publish the Plus allowance.
