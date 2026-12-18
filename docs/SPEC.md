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

# Electronic consent for Sadino ICF v1.2

## Part A — Participant experience and scope

Before starting or resuming the survey, participants can read a short notice explaining the study, eligibility (18 or older), five-sentence batches, optional translations, time, risks, benefits, voluntary participation and how the team reviews and exports responses. Include the study email for questions before agreeing. Explain that stopping leaves saved answers in place. Keep the existing English Night design.

Show the first-person statement “I have read how my data will be used and agree to take part in this study.” Make the age requirement visible on every screen. Where a checkbox appears, require it. Selecting “Agree and start” gives consent. Closing the notice gives none. Explain that the website records the notice version and agreement time against the anonymous session without asking for a name or signature.

Explain how to copy the private code after the first saved answer, reuse it across batches and email sadino.thesis@gmail.com to withdraw a session without giving a name or reason. Explain code loss, email privacy and the limits on earlier downloads, backups and published totals.

Earlier responses and recorded agreements stay intact. Returning participants with an older notice must agree again before continuing. They can decline and still access their existing withdrawal code. The website cannot recover agreements already overwritten before this change.

The draft leaves retention unresolved. Do not invent a period or imply SLU-REC approval. This scope excludes publishing the full form, changing the Word file and deploying to production.

### Acceptance criteria

- Given a new participant on mobile or desktop, when they read the notice, then eligibility, data use, questions, withdrawal and the agreement are accessible before participation.
- Given no agreement, when the participant closes the notice or leaves, then no consent is recorded and the survey cannot start.
- Given explicit agreement, when the participant starts, then the server records the current notice version and time. Continuing another batch under that version requires no repeat agreement.
- Given an older session, when the participant resumes, then new assignments and saves wait for fresh agreement. Existing responses, previous receipt and reference code survive renewal.
- Given a saved answer, when the participant declines renewal, then the existing withdrawal code remains available without answering again.
- Given a phone or keyboard user, when they read, close or accept the notice, then all text and controls remain reachable, focus is visible and no horizontal scrolling is needed.

## Part B — Implementation constraints

Coordinate a new website notice identifier with an additive SQL migration. Preserve the prior version and timestamp atomically before replacing the current receipt. Keep history service-only, linked to its attempt and removed on confirmed withdrawal. Never infer acceptance. Enforce the version on all start, resume, allocation and submission paths. Reject stale clients safely. Verify repeated acceptance, stale submissions and withdrawal with disposable data. Update release checks, tests and documentation. Check the layout on mobile and desktop.

### Standards applied

- Research ethics and privacy. Use the supplied SLU-REC survey template Part II, SADINO Informed Consent Guidelines and Sadino ICF v1.2 draft for voluntary agreement and opportunity to ask questions. Electronic documentation remains proposed for review.
- Accessibility and responsive design. Follow [Night](DESIGN-SYSTEM.md) and [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/) for reflow, keyboard operation, labels and focus.
- Database integrity and software verification. Use [PostgreSQL transactions](https://www.postgresql.org/docs/current/tutorial-transactions.html) for receipt preservation and [Gherkin](https://cucumber.io/docs/gherkin/reference/) for acceptance tests.

## Research response retention and archiving (Balanced, approved)

### Part A — Participant experience

The Word form and website will explain when archiving starts, who can access the archive, how long it lasts, and what happens afterward. Approved retention terms follow.

> We will keep your individual responses securely until Thesis 2 receives final approval, including any required revisions. We expect approval in May 2027. From the date of final approval, we will archive your responses for five years. Only the research team will have access to the archive. At the end of those five years, we will securely delete your individual responses.

May 2027 is an estimate. This policy covers individual responses. It sets no new rule for the validated dataset. Keep the existing withdrawal limits visible. This change covers consent and its records. It does not move, delete or grant new access to data.

- Given either format, when a participant reads the notice before agreeing, then the retention terms and version match across both formats.
- Given a participant on mobile or desktop, when they review the notice, then all terms and controls are reachable by keyboard and touch.
- Given an older agreement, when the participant returns, then continuing requires renewed agreement. Declining still allows access to the withdrawal code.
- Given renewal, when the server records the new version and time, then earlier receipts and responses remain intact. Renewal does not imply retroactive permission for other attempts.

### Part B — Implementation

Update Sadino-Informed-Consent-Form-v1.docx and the website notice together. Check all version references, document integrity and layout. Use a forward migration for v5, preserve restricted consent history, update readiness checks and reject stale writes. Test renewal, refusal, withdrawal and repeat acceptance on disposable data. Check the rendered website on mobile and desktop. Production rollout requires separate authorization.

### Standards applied

- Research ethics and privacy. Follow the SADINO guidelines and SLU-REC survey template. Use [RA 10173, section 16(b)(7)](https://privacy.gov.ph/Data-Privacy-Act/) as a reference for disclosing storage duration.
- Accessibility. Test reflow and keyboard access against [WCAG 2.2](https://www.w3.org/TR/WCAG22/).
- Database integrity. Preserve earlier receipts in the same [PostgreSQL transaction](https://www.postgresql.org/docs/current/tutorial-transactions.html) as renewal.
