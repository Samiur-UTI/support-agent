# Releasing and rolling back

An image is named by its digest (`sha256:...`), which never changes. A release sets the app and the
migration job to one digest. The payment mock and Postgres stay as they are.

## A release
Every push to `main` runs `.github/workflows/ci.yml`:
1. **test, secrets, evaluate** must all pass. `evaluate` starts the app and sends it the messages in `eval/cases.json`.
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
