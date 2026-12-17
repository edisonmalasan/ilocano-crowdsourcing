# Handling a withdrawal

Each reference covers one participation attempt, including partial answers and every
batch continued in that attempt. It cannot identify a person across attempts.
Finish ends local access. It leaves saved answers and the reference in the database.

## Before collecting responses

1. Review the revised consent notice and ICF with the adviser and ethics committee.
   Agree on mailbox access, retention and deletion dates, downloaded data and backups.
   Verify that the team controls sadino.thesis@gmail.com.
2. Test the matching build and forward migrations on disposable data. Roll them out
   together during a collection pause. The production build checks the service-only
   withdrawal and allocation functions. Never use the progress reset script for a request.
3. Require explicit agreement to notice `2026-12-18-v3`. Do not assign consent to
   historical attempts. An old session that ended without a reference cannot be located
   by email alone.

## Process a request

1. The participant emails sadino.thesis@gmail.com with the reference they saved.
   Do not ask for a name, ID, reason, browser token or validation link. Keep requests
   in the restricted mailbox. Avoid copying the message or code into tickets or logs.
2. Sign in to the researcher area and open **Withdrawals**. Enter the exact reference.
   Check the counts and the request. If the reference fails, ask the sender to recheck it.
   Never guess a similar code or disclose any answers.
3. Reauthenticate and confirm only when the request matches. Removal covers the
   entire attempt, including corrections, translations and unfinished batches.
   If the preview expires or counts change, review a fresh preview before proceeding.
   If the connection breaks, investigate the outcome before reporting success.
4. Refresh coverage and replace prior working exports with fresh ones. An entry
   may become eligible again if any required contribution is missing. Check derived
   datasets and copies held by other authorized researchers under the approved policy.
5. Reply without quoting the code or answers. Follow the agreed mailbox retention
   schedule. Email can associate the sender with a session even though the survey
   stores no email address.

## Backup recovery

The website cannot recall downloaded files, backups or published results. Its minimal
audit log cannot identify a removed attempt. Keep restores offline until the team can
verify that withdrawn rows have been excluded under the approved recovery procedure.
If reconciliation is impossible, do not resume collection or export from that restore.

## Verify simultaneous requests locally

The optional race test requires PostgreSQL server binaries (`initdb` and `pg_ctl`
on PATH) and the Node package `pg@8` available through NODE_PATH. Use a private
development machine. The script starts a temporary loopback-only cluster with
trust authentication and synthetic data. It does not use the application's database.

Run `node scripts/test-withdrawal-races.mjs`. The test holds the first withdrawal
open until a replay, an independent confirmation and a late save are blocked. It
checks their results after commit and verifies that no attempt or ticket remains.
