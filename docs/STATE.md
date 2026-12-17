# State

Updated 18 December 2026 · Branch `feat/withdrawal-reference-sidebar` · Last work commit `47fbb7f`

## Now

The approved withdrawal feature is implemented locally. The hosted database and website
have not been changed during this work.

## Done this session

- Added one private reference per attempt, available after a saved answer and across batches.
- Added a protected researcher sidebar and a withdrawal workflow with reauthentication,
  preview counts, single-use confirmations and anonymous audit events.
- Updated the website notice to `2026-12-18-v3` and created the v1.1 Word draft.
  The two existing Word drafts remain local and unchanged.
- Checked mobile and desktop layouts using a synthetic researcher session. Verified
  concurrent withdrawal, replay and a late save against a disposable PostgreSQL cluster.
- Passed typecheck, lint, formatting, 2,386 unit and DOM tests and a local production
  build with placeholder database settings.
- All 368 integration tests in 27 files passed serially with no unhandled errors.
  The import test adapters yield every 128 writes to keep worker messages moving.

## Next

1. Resolve the research team's open decisions in [DECISIONS.md](DECISIONS.md).
2. With separate release approval, coordinate both December 18 migrations and the
   matching build using [CONSENT-MIGRATION.md](CONSENT-MIGRATION.md).

## Blockers

No production release has been authorized. The Word draft needs review.

## Open decisions

Mailbox retention, handling prior exports and backup reconciliation remain with the team.
