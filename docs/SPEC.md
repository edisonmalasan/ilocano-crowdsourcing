# Reference codes, withdrawals and researcher navigation

Approved · Hardened scope · 18 December 2026

## Part A — What changes

After each completed batch, participants can copy their private reference code before continuing or finishing. The same code covers all batches in one attempt, including after a reload. Because answers save individually, participants can also retrieve the code after their first saved answer if they stop early. Finish clears local access. A new attempt gets a new code. A saved code remains usable after Finish.

Proposed wording for the website and informed consent form

> Keep your reference code private. To withdraw all answers from this session, email sadino.thesis@gmail.com with your code. You do not need to give your name or a reason. Your email will link your address to this session for the research team. The website does not store it with your answers. Anyone with the code could request removal. If you lose it after your session ends, we may be unable to locate your answers.

Email opens a request. The team processes it manually. The signed-in Night sidebar opens Overview, Entries, Withdrawals and Exports. Researchers enter an exact code, check the number of affected batches and answers, sign in again and confirm permanent removal. The website removes this attempt and its answers from the active database, releases reservations and updates coverage and future exports. A minimal log records the action without the code, email or answers.

> Removal affects the study database and future exports. It cannot recall earlier downloads, backups or published totals.

Before collection, the team must confirm how to handle existing copies, backup restores and withdrawal emails with the adviser and ethics committee. Limit mailbox access, set an email deletion deadline and require withdrawal reconciliation before reopening a restored database. No automatic inbox access, retroactive identification of past participants, production deletion or deployment is included.

### Acceptance criteria

- Given a saved answer, when the participant opens withdrawal instructions or finishes a batch, then the code and email are available even if clipboard access fails.
- Given a continued attempt, when another batch finishes or the page reloads, then the code stays the same. Given a fresh attempt, when it saves an answer, then its code differs.
- Given a valid code after Finish, when a researcher previews it, then only that attempt's counts appear. Invalid codes, expired sessions, failed reauthentication and cancellation cause no deletion.
- Given confirmed removal, when coverage and exports refresh, then only remaining responses count. Entries missing a judgment or either translation become eligible again subject to normal exclusions. Other attempts and source data stay intact.
- Given concurrent saves, allocation, duplicate removal or a database failure, when the operations settle, then removal succeeds at most once, leaves no partial deletion and cannot be undone by a late save. Changed counts require a new preview.
- Given a keyboard or mobile user, when navigating the sidebar or confirmation, then focus, closing and error recovery work. Signed-out visitors cannot access researcher tools.

## Part B — Implementation constraints

Use a unique, server-generated random reference of at least 128 bits per attempt, separate from all session and batch credentials. Persist it behind service-only access with atomic creation and collision retry. Require proof of the current attempt for display. Never include codes in URLs, telemetry, logs or exports. Do not store a second browser identifier. Leave historical receipts intact and version the revised consent before new collection. Preserve both original Word drafts and prepare a revised copy.

Use an additive migration. Serialize withdrawal with writes and allocation on the attempt. Bind a short-lived, single-use confirmation to the authenticated session, target and preview. Check authorization and origin server-side, throttle lookup and reauthentication, and commit the deletion and minimal audit event together. Record only event ID, time, action and outcome. Avoid the global reset script. Test with disposable fixtures only.

Adapt the Aceternity sidebar to the existing protected layout and Night tokens using pnpm. Keep sign-in outside the layout. Verify responsive states, reduced motion, keyboard focus, permissions, coverage, exports and database races.

### Standards applied

- Research privacy and consent — [NPC implementing rules, Rule IV](https://privacy.gov.ph/implementing-rules%20regulations-data-privacy-act-2012/) guide disclosure and data minimization.
- Web security and product safety — [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html) guides reauthentication and throttling.
- Visual design, responsive web delivery and accessibility — [Night](DESIGN-SYSTEM.md) and [WCAG 2.2](https://www.w3.org/TR/WCAG22/) guide navigation, focus, reflow and deletion confirmation.
- Software delivery and database integrity — [PostgreSQL explicit locking](https://www.postgresql.org/docs/current/explicit-locking.html) guides transaction and concurrency tests.
