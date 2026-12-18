# State

Updated 18 December 2026 · Branch `feat/electronic-consent` · Last implementation commit `9eec7ad`

## Now

The electronic consent update for ICF v1.2 is verified on the feature branch.
Production still uses the prior notice. No hosted migrations ran for this update.

## Done this session

- Added notice `2026-12-18-v4`, renewal and access to withdrawal codes without renewed consent.
- Preserved previous receipts during renewal and removed history on confirmed withdrawal.
- Added a production build check for the new schema and restricted history access.
- Passed 2,160 unit tests, 233 DOM tests and 376 integration tests, plus type checking,
  lint, formatting and the local production build.
- Verified renewal and withdrawal races on disposable PostgreSQL. Checked the dialog
  and returning participant controls in Chromium at 320, 375 and 1,440 pixels.
- Both untracked Word files remain local.

## Next

Confirm electronic consent and the retention period with SLU-REC. Obtain separate
release approval before merging or deploying. Follow [the rollout](CONSENT-MIGRATION.md)
for both forward migrations and the matching website build.

## Limits and open decisions

The manual progress reset leaves archived receipts behind. Never use it for withdrawal.
Earlier overwritten receipts cannot be recovered. See [decisions](DECISIONS.md) for
mailbox retention, downloaded copies and handling of backups.
