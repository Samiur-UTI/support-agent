# Releasing and rolling back

An image is named by its digest (`sha256:...`), which never changes. A release sets the app and the
migration job to one digest. The payment mock and Postgres stay as they are.

## A release
Every push to `main` runs `.github/workflows/ci.yml`:
1. **test, secrets, evaluate** must all pass. `evaluate` runs the 32 cases in `eval/cases.ts` against the compiled app, with recorded answers of the real model, and checks that the app starts.
2. **image** builds the image and writes its digest in the run's summary. Keep it: a rollback needs it.
3. **release** runs `scripts/release.mjs`: make a plan, check it, apply it, then wait until `/health` names
   the new digest and `/health/payments` reaches the provider. "Applied" alone is not "live".

Without the secret `RAILWAY_TOKEN` the release job says "NOT RELEASED" and does nothing.

## What blocks a release
- A failing test, a key in the history, or one wrong evaluation answer: no image is built.
- A plan with any line that is not on the list in `scripts/plan-gate.ts`, for example a new mock image, a deleted
  service or another setting. Nothing is changed. A person reads the plan and applies such a change by hand.
- A new app that is not healthy: Railway keeps the old one running, and the job fails with the rollback command.

## Going back
GitHub, Actions, **rollback**, Run workflow, paste the older digest. Or:

    gh workflow run rollback.yml -f digest=sha256:<digest>
    node scripts/release.mjs sha256:<digest>      # by hand, logged in to Railway, from a folder linked with "railway link"

Then **revert the bad commit on `main`**. Otherwise the next push builds it again and releases it.

- A rollback changes the code, not the tables. So a migration must also work with the app version before it.
- Images built before this script do not name their release. Going back to one works, but the script cannot
  see it and fails after 5 minutes. Check that one in the Railway dashboard.

`node scripts/release.mjs sha256:<digest> --dry-run` only makes and checks the plan.

## Tried for real, 24 Dec 2026
- **Blocked release:** commit `1791017` added an extra field to the 409 answer, on purpose. All 205 unit tests passed, but the
  evaluation failed with `unexpected fields: used_by`, so no image was built. Commit `6218cd0` took it back.
  [The blocked run](https://github.com/Samiur-UTI/support-agent/actions/runs/51465863729)
- **Rollback:** from `sha256:5fd27438...` to `sha256:54597b9d...` in 25 s, then forward again in 36 s. `/health` was asked about
  once a second, and all 83 answers were 200. The payment mock and PostgreSQL were not restarted.
- Both were run by hand with `scripts/release.mjs`. The release job and the rollback workflow need `RAILWAY_TOKEN`.

## Tried on the live app, 26 Dec 2026
- **Rollback with the GitHub workflow:** from `sha256:ddc30cba...` to `sha256:4f6de888...` in 46 s
  ([run](https://github.com/Samiur-UTI/support-agent/actions/runs/51975492348)), then forward again in 53 s
  ([run](https://github.com/Samiur-UTI/support-agent/actions/runs/51975583170)). `/health` was asked 70 times and always answered.
- **Restart during open refunds:** 20 new test customers each cancelled one small order while the app was restarted. About 16 refunds
  were open when it stopped. It was away for about 8.5 s, and every refund was confirmed exactly once.
- **An older version has its old mistakes.** Before going back, check what the newer one fixed. Without the two Cloudflare variables
  the app runs in rules mode, and then it changes no order by itself.

## Is it still up?

`.github/workflows/uptime.yml` runs `scripts/uptime.sh` about every 15 minutes. It asks whether the app answers, reaches its database, and reaches a payment provider that still has its records. Each question is tried four times over about a minute. If one still fails, the run fails and GitHub sends an email. GitHub may start it late, so an outage can last 20 minutes or more before anyone hears of it.

By hand: `bash scripts/uptime.sh https://the-app`
