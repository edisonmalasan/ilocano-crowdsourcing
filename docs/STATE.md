# State

Updated 18 December 2026 · Branch `feat/consent-retention` · Implementation `f9daa43`

## Now

Website notice 2026-12-18-v5 and local ICF v1.3 have matching retention terms.
Production remains on v4 from PR #255. No hosted migrations ran for v5.

## Done

- Added five years of research-team-only archiving from actual final Thesis 2
  approval, followed by secure deletion of individual responses.
- Verified 2,161 unit, 233 DOM and 382 integration tests, type checking, lint,
  formatting and a local production build with preview settings.
- Verified concurrent renewals and withdrawals on disposable PostgreSQL.
- Checked the notice in Chromium at 320, 375 and 1,440 pixels.
- Verified the local v1.3 Word file and matching text. Pagination remains unchecked.
  Local Word file changes are excluded from the branch.

## Next

Confirm the revised terms and archive arrangements before release. Obtain release
approval and follow [the rollout](CONSENT-MIGRATION.md). The team manages
archiving and deletion separately. May 2027 is an estimated approval date.
