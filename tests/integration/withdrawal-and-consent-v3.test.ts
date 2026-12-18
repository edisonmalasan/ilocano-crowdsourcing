import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  applyMigrationByName,
  applyMigrations,
  applyMigrationsUntil,
  readMigrations,
} from "./support/migrations";
import {
  applySql,
  asRole,
  closeTestDatabase,
  createTestDatabase,
  query,
  truncateAll,
  type TestDatabase,
} from "./support/pglite";

const MIGRATION = "20261218010000_withdrawal_and_consent_v3.sql";
const V5_MIGRATION = "20261219030000_consent_retention_v5.sql";
const PRIOR_MIGRATION = "20261026100000_normalized_transit_arrays.sql";
const CONSENT_V3 = "2026-12-18-v3";
const ACTIVE_CONSENT = "2026-12-18-v4";

const ATTEMPT_A = "VAL_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ATTEMPT_B = "VAL_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const LEGACY_ATTEMPT = "VAL_deadbeef";

const BATCH_A1 = "BAT_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BATCH_A2 = "BAT_11111111111111111111111111111111";
const BATCH_B1 = "BAT_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const SESSION_DIGEST_1 = createHash("sha256").update("session-1").digest("hex");
const SESSION_DIGEST_2 = createHash("sha256").update("session-2").digest("hex");

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  // This historical suite covers v3 behavior as extended by v4, before v5 changes the contract.
  await applyMigrationsUntil(db, V5_MIGRATION);
}, 120_000);

afterAll(async () => {
  await closeTestDatabase(db);
});

beforeEach(async () => {
  await truncateAll(db);
});

async function seedDataset(ids: readonly string[] = ["D_1", "D_2", "D_3"]): Promise<void> {
  const values = ids
    .map(
      (id, idx) =>
        `('${id}', 'destination_only', 'Instruction for ${id}.', '{"id":"${id}"}'::jsonb, ${idx + 1}, 'Destination Only')`,
    )
    .join(", ");
  await applySql(
    db,
    `insert into public.dataset_entries (id, category, instruction, source_payload, source_entry_id, category_name) values ${values}`,
    "seed dataset",
  );
}

async function seedAttempt(
  validatorId: string,
  consentVersion: string | null = ACTIVE_CONSENT,
  proficiency: string | null = "fluent",
): Promise<void> {
  await query(
    db,
    `insert into public.validators (id, ilocano_proficiency, consent_version, consent_accepted_at)
     values ($1, $2, $3, $4)`,
    [
      validatorId,
      proficiency,
      consentVersion,
      consentVersion === null ? null : "2026-12-18T00:00:00Z",
    ],
  );
}

async function seedBatch(
  batchId: string,
  validatorId: string,
  entryIds: readonly string[],
): Promise<void> {
  await query(
    db,
    `insert into public.validation_batches (id, validator_id, created_at) values ($1, $2, now())`,
    [batchId, validatorId],
  );
  for (let i = 0; i < entryIds.length; i++) {
    await query(
      db,
      `insert into public.batch_entries (batch_id, dataset_entry_id, position) values ($1, $2, $3)`,
      [batchId, entryIds[i], i + 1],
    );
  }
}

async function submitAnswer(args: {
  responseId: string;
  batchId: string;
  entryId: string;
  evaluation?: "correct_natural" | "correct_unnatural" | "incorrect" | "cannot_evaluate";
  corrected?: string | null;
  english?: string | null;
  filipino?: string | null;
}): Promise<{ status: string; refusal_reason: string | null }> {
  const rows = await query<{ status: string; refusal_reason: string | null }>(
    db,
    `select status, refusal_reason from public.submit_validation_response_v3($1,$2,$3,$4,$5,$6,$7,now())`,
    [
      args.responseId,
      args.batchId,
      args.entryId,
      args.evaluation ?? "correct_natural",
      args.corrected ?? null,
      args.english ?? null,
      args.filipino ?? null,
    ],
  );
  return rows[0]!;
}

async function getReference(validatorId: string | null): Promise<string | null> {
  const rows = await query<{ code: string | null }>(
    db,
    `select public.withdrawal_reference($1) as code`,
    [validatorId],
  );
  return rows[0]!.code;
}

async function previewWithdrawal(
  code: string | null,
  sessionDigest: string | null,
): Promise<{ ticket: string; batches: number; answers: number } | null> {
  const rows = await query<{ result: { ticket: string; batches: number; answers: number } | null }>(
    db,
    `select public.preview_withdrawal($1, $2) as result`,
    [code, sessionDigest],
  );
  return rows[0]!.result;
}

async function confirmWithdrawal(
  ticket: string | null,
  sessionDigest: string | null,
): Promise<string> {
  const rows = await query<{ outcome: string }>(
    db,
    `select public.confirm_withdrawal($1, $2) as outcome`,
    [ticket, sessionDigest],
  );
  return rows[0]!.outcome;
}

describe("withdrawal migration, consent 2026-12-18-v3, and RPC contract", () => {
  it("sorts after prior migrations and refuses cleanly when prerequisites are missing", async () => {
    const filenames = (await readMigrations()).map((m) => m.filename);
    const idx = filenames.indexOf(MIGRATION);
    expect(idx).toBeGreaterThan(filenames.indexOf(PRIOR_MIGRATION));
    expect(idx).toBeLessThan(filenames.indexOf("20261218235959_withdrawal_readiness.sql"));

    const emptyDb = await createTestDatabase();
    try {
      const migrationSql = (await readMigrations()).find((m) => m.filename === MIGRATION)!.sql;
      await expect(emptyDb.exec(migrationSql)).rejects.toThrow(
        /withdrawal_and_consent_v3 precondition: missing relation/,
      );
    } finally {
      await closeTestDatabase(emptyDb);
    }
  });

  it("preserves historical consent receipts and data while enforcing 2026-12-18-v3 across SQL RPCs", async () => {
    const legacy = await createTestDatabase();
    try {
      await applyMigrationsUntil(legacy, MIGRATION);
      await query(
        legacy,
        `insert into public.dataset_entries (id, category, instruction, source_payload)
         values ('D_1', 'destination_only', 'Immutable instruction.', '{}')`,
      );
      await query(
        legacy,
        `insert into public.validators (id, ilocano_proficiency, consent_version, consent_accepted_at)
         values ($1, 'fluent', '2026-10-22-v2', '2026-10-22T01:00:00Z'),
                ($2, 'native', '2026-10-21-v1', '2026-10-21T01:00:00Z'),
                ($3, 'basic', null, null)`,
        [ATTEMPT_A, ATTEMPT_B, "VAL_cccccccccccccccccccccccccccccccc"],
      );
      await query(
        legacy,
        `insert into public.validation_batches (id, validator_id, created_at)
         values ($1, $2, '2026-10-22T02:00:00Z')`,
        [BATCH_A1, ATTEMPT_A],
      );
      await query(
        legacy,
        `insert into public.batch_entries (batch_id, dataset_entry_id, position) values ($1, 'D_1', 1)`,
        [BATCH_A1],
      );
      await query(
        legacy,
        `insert into public.validations (id, validator_id, dataset_entry_id, batch_id, evaluation, english_translation)
         values ('R_old', $1, 'D_1', $2, 'correct_natural', 'Old English.')`,
        [ATTEMPT_A, BATCH_A1],
      );

      const beforeValidators = await query(
        legacy,
        `select to_jsonb(v) row from public.validators v order by id`,
      );
      const beforeValidations = await query(
        legacy,
        `select to_jsonb(v) row from public.validations v order by id`,
      );

      await applyMigrationByName(legacy, MIGRATION);

      expect(
        await query(legacy, `select to_jsonb(v) row from public.validators v order by id`),
      ).toEqual(beforeValidators);
      expect(
        await query(legacy, `select to_jsonb(v) row from public.validations v order by id`),
      ).toEqual(beforeValidations);

      // Historical 2026-10-22-v2 receipt is now stale for allocation, start, renewal, and submission.
      for (const fn of [
        "allocate_validation_batch_v3",
        "allocate_validation_batch_v5",
        "allocate_validation_batch_v6",
      ]) {
        await expect(
          query(legacy, `select * from public.${fn}($1, $2, 5, 300, now())`, [ATTEMPT_A, BATCH_A2]),
        ).rejects.toThrow("consent_required");
      }

      expect(
        await query(legacy, `select public.renew_validation_batch_v1($1, $2, 300) ok`, [
          ATTEMPT_A,
          BATCH_A1,
        ]),
      ).toEqual([{ ok: false }]);
      expect(
        await query(legacy, `select public.start_validation_batch_v2($1, $2, 5, 300, now()) res`, [
          ATTEMPT_A,
          BATCH_A2,
        ]),
      ).toEqual([{ res: { status: "failed", reason: "consent_required" } }]);
      expect(
        await query(
          legacy,
          `select status, refusal_reason from public.submit_validation_response_v3('R_new', $1, 'D_1', 'correct_natural', null, null, null, now())`,
          [BATCH_A1],
        ),
      ).toEqual([{ status: "refused", refusal_reason: "consent_required" }]);

      // Old consent version is rejected by record_attempt_consent_v2; v3 is accepted and idempotent.
      await expect(
        query(legacy, `select public.record_attempt_consent_v2($1, '2026-10-22-v2', now())`, [
          ATTEMPT_A,
        ]),
      ).rejects.toThrow("consent_required");

      expect(
        await query(
          legacy,
          `select public.record_attempt_consent_v2($1, $2, '2026-12-18T01:00:00Z') res`,
          [ATTEMPT_A, CONSENT_V3],
        ),
      ).toEqual([{ res: "accepted" }]);
      expect(
        await query(
          legacy,
          `select public.record_attempt_consent_v2($1, $2, '2026-12-18T02:00:00Z') res`,
          [ATTEMPT_A, CONSENT_V3],
        ),
      ).toEqual([{ res: "accepted" }]);

      const [updated] = await query<{ consent_version: string; accepted: string }>(
        legacy,
        `select consent_version, consent_accepted_at::text accepted from public.validators where id = $1`,
        [ATTEMPT_A],
      );
      expect(updated!.consent_version).toBe(CONSENT_V3);
      expect(updated!.accepted).toContain("01:00:00");

      // Readiness contract remains satisfied.
      expect(await query(legacy, `select public.allocation_readiness_v2() r`)).toEqual([
        { r: "sadino-start-v2-transit-arrays-v1" },
      ]);
    } finally {
      await closeTestDatabase(legacy);
    }
  }, 120_000);

  it("enforces active 128-bit browser credential format and answer requirement in withdrawal_reference", async () => {
    await seedDataset(["D_1", "D_2"]);
    await seedAttempt(ATTEMPT_A);
    await seedAttempt(ATTEMPT_B);
    await seedAttempt(LEGACY_ATTEMPT);
    await seedBatch(BATCH_A1, ATTEMPT_A, ["D_1", "D_2"]);
    await seedBatch("BAT_legacy", LEGACY_ATTEMPT, ["D_1"]);
    await seedBatch(BATCH_B1, ATTEMPT_B, ["D_1"]);

    // Legacy 8-hex, malformed, uppercase, unknown, and zero-answer attempts all return null.
    expect(await getReference(null)).toBeNull();
    expect(await getReference("VAL_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")).toBeNull();
    expect(await getReference("not-a-validator")).toBeNull();
    expect(await getReference("VAL_ffffffffffffffffffffffffffffffff")).toBeNull();
    expect(await getReference(ATTEMPT_A)).toBeNull();

    await query(
      db,
      `insert into public.validations (id, validator_id, dataset_entry_id, batch_id, evaluation)
       values ('R_leg', $1, 'D_1', 'BAT_legacy', 'cannot_evaluate')`,
      [LEGACY_ATTEMPT],
    );
    expect(await getReference(LEGACY_ATTEMPT)).toBeNull();
    expect(await query(db, `select count(*)::int n from public.withdrawal_references`)).toEqual([
      { n: 0 },
    ]);

    // First saved answer (even cannot_evaluate) mints a 32-lowercase-hex code, stable across batches/calls.
    expect(
      await submitAnswer({
        responseId: "R_a1",
        batchId: BATCH_A1,
        entryId: "D_1",
        evaluation: "cannot_evaluate",
      }),
    ).toMatchObject({ status: "recorded" });

    const codeA1 = await getReference(ATTEMPT_A);
    expect(codeA1).toMatch(/^[0-9a-f]{32}$/);
    expect(codeA1).not.toBe(ATTEMPT_A.slice(4));
    expect(codeA1).not.toBe(BATCH_A1.slice(4));

    await seedBatch(BATCH_A2, ATTEMPT_A, []);
    expect(
      await submitAnswer({
        responseId: "R_a2",
        batchId: BATCH_A1,
        entryId: "D_2",
        evaluation: "correct_natural",
        english: "Go there.",
      }),
    ).toMatchObject({ status: "recorded" });

    const codeA2 = await getReference(ATTEMPT_A);
    expect(codeA2).toBe(codeA1);

    // Distinct attempt receives a distinct code.
    await submitAnswer({
      responseId: "R_b1",
      batchId: BATCH_B1,
      entryId: "D_1",
      evaluation: "correct_natural",
    });
    const codeB = await getReference(ATTEMPT_B);
    expect(codeB).toMatch(/^[0-9a-f]{32}$/);
    expect(codeB).not.toBe(codeA1);
  });

  it("previews only the target attempt's counts and binds a one-use expiring session-scoped ticket", async () => {
    await seedDataset(["D_1", "D_2", "D_3"]);
    await seedAttempt(ATTEMPT_A);
    await seedAttempt(ATTEMPT_B);
    await seedBatch(BATCH_A1, ATTEMPT_A, ["D_1", "D_2"]);
    await seedBatch(BATCH_A2, ATTEMPT_A, ["D_3"]);
    await seedBatch(BATCH_B1, ATTEMPT_B, ["D_1"]);

    await submitAnswer({ responseId: "R_a1", batchId: BATCH_A1, entryId: "D_1" });
    await submitAnswer({ responseId: "R_a2", batchId: BATCH_A2, entryId: "D_3" });
    await submitAnswer({ responseId: "R_b1", batchId: BATCH_B1, entryId: "D_1" });

    const codeA = (await getReference(ATTEMPT_A))!;

    // Invalid lookups return null and never expose tickets.
    expect(await previewWithdrawal(null, SESSION_DIGEST_1)).toBeNull();
    expect(await previewWithdrawal("0".repeat(32), SESSION_DIGEST_1)).toBeNull();
    expect(await previewWithdrawal(codeA.toUpperCase(), SESSION_DIGEST_1)).toBeNull();
    expect(await previewWithdrawal(` ${codeA} `, SESSION_DIGEST_1)).toBeNull();
    expect(await previewWithdrawal(codeA, null)).toBeNull();
    expect(await previewWithdrawal(codeA, " \u2003 ")).toBeNull();

    const preview = await previewWithdrawal(codeA, SESSION_DIGEST_1);
    expect(preview).not.toBeNull();
    expect(preview!.ticket).toMatch(/^[0-9a-f]{64}$/);
    expect(preview!.batches).toBe(2);
    expect(preview!.answers).toBe(2);

    // Only the hash of the ticket is persisted, never the raw ticket.
    const storedTickets = await query<{ ticket_hash: string }>(
      db,
      `select ticket_hash from public.withdrawal_tickets`,
    );
    expect(storedTickets).toHaveLength(1);
    expect(storedTickets[0]!.ticket_hash).not.toBe(preview!.ticket);
    expect(storedTickets[0]!.ticket_hash).toBe(
      createHash("sha256").update(preview!.ticket).digest("hex"),
    );

    // Wrong session digest or malformed ticket returns 'invalid' without consuming the real ticket.
    expect(await confirmWithdrawal("not-a-ticket", SESSION_DIGEST_1)).toBe("invalid");
    expect(await confirmWithdrawal("0".repeat(64), SESSION_DIGEST_1)).toBe("invalid");
    expect(await confirmWithdrawal(preview!.ticket, SESSION_DIGEST_2)).toBe("invalid");
    expect(await confirmWithdrawal(preview!.ticket, "")).toBe("invalid");
    expect(await query(db, `select count(*)::int n from public.validators`)).toEqual([{ n: 2 }]);

    // Expired ticket returns 'stale' and becomes consumed (cannot be replayed).
    await query(
      db,
      `update public.withdrawal_tickets set expires_at = clock_timestamp() - interval '1 second'`,
    );
    expect(await confirmWithdrawal(preview!.ticket, SESSION_DIGEST_1)).toBe("stale");
    expect(await confirmWithdrawal(preview!.ticket, SESSION_DIGEST_1)).toBe("invalid");
    expect(await query(db, `select count(*)::int n from public.validators`)).toEqual([{ n: 2 }]);
  });

  it("refuses stale previews when batches or answers change, and allows a fresh preview to remove", async () => {
    await seedDataset(["D_1", "D_2", "D_3"]);
    await seedAttempt(ATTEMPT_A);
    await seedBatch(BATCH_A1, ATTEMPT_A, ["D_1", "D_2"]);
    await submitAnswer({ responseId: "R_a1", batchId: BATCH_A1, entryId: "D_1" });

    const codeA = (await getReference(ATTEMPT_A))!;
    const stalePreview = (await previewWithdrawal(codeA, SESSION_DIGEST_1))!;
    expect(stalePreview).toMatchObject({ batches: 1, answers: 1 });

    // Participant saves another answer after researcher previewed.
    await submitAnswer({ responseId: "R_a2", batchId: BATCH_A1, entryId: "D_2" });
    expect(await confirmWithdrawal(stalePreview.ticket, SESSION_DIGEST_1)).toBe("stale");
    expect(await query(db, `select count(*)::int n from public.validations`)).toEqual([{ n: 2 }]);

    // Fresh preview captures updated count; then allocating a second batch also invalidates it.
    const freshPreview1 = (await previewWithdrawal(codeA, SESSION_DIGEST_1))!;
    expect(freshPreview1).toMatchObject({ batches: 1, answers: 2 });

    expect(
      await query(db, `select public.start_validation_batch_v2($1, $2, 5, 1800, now()) res`, [
        ATTEMPT_A,
        BATCH_A2,
      ]),
    ).toMatchObject([{ res: { status: "started", batchId: BATCH_A2 } }]);

    expect(await confirmWithdrawal(freshPreview1.ticket, SESSION_DIGEST_1)).toBe("stale");

    // Re-preview reflects 2 batches, 2 answers and confirms removal.
    const freshPreview2 = (await previewWithdrawal(codeA, SESSION_DIGEST_1))!;
    expect(freshPreview2).toMatchObject({ batches: 2, answers: 2 });
    expect(await confirmWithdrawal(freshPreview2.ticket, SESSION_DIGEST_1)).toBe("removed");

    // Replay of consumed ticket returns 'invalid'.
    expect(await confirmWithdrawal(freshPreview2.ticket, SESSION_DIGEST_1)).toBe("invalid");
  });

  it("removes attempt data, releases reservations, restores pooled eligibility, and isolates other attempts and dataset", async () => {
    await seedDataset(["D_1", "D_2", "D_3"]);
    await seedAttempt(ATTEMPT_A);
    await seedAttempt(ATTEMPT_B);

    // Attempt A reserves D_1..D_3 via batch start, answers D_1 (judgment+English) and D_2 (all 3 pillars).
    await seedBatch(BATCH_A1, ATTEMPT_A, ["D_1", "D_2", "D_3"]);
    await query(
      db,
      `select * from public.claim_entry_reservations($1, array['D_1','D_2','D_3'], 1800)`,
      [ATTEMPT_A],
    );
    await query(
      db,
      `insert into public.validation_sessions (id, validator_id) values ('SES_a', $1)`,
      [ATTEMPT_A],
    );
    await submitAnswer({
      responseId: "R_a1",
      batchId: BATCH_A1,
      entryId: "D_1",
      evaluation: "incorrect",
      corrected: "Corrected D_1.",
      english: "English D_1.",
    });
    await submitAnswer({
      responseId: "R_a2",
      batchId: BATCH_A1,
      entryId: "D_2",
      evaluation: "correct_natural",
      english: "English D_2.",
      filipino: "Filipino D_2.",
    });

    // Attempt B contributes Filipino on D_1 (completing D_1 together with A!) and full coverage on D_2.
    await seedBatch(BATCH_B1, ATTEMPT_B, ["D_1", "D_2"]);
    await query(db, `select * from public.claim_entry_reservations($1, array['D_1','D_2'], 1800)`, [
      ATTEMPT_B,
    ]);
    await submitAnswer({
      responseId: "R_b1",
      batchId: BATCH_B1,
      entryId: "D_1",
      evaluation: "correct_natural",
      filipino: "Filipino D_1.",
    });
    await submitAnswer({
      responseId: "R_b2",
      batchId: BATCH_B1,
      entryId: "D_2",
      evaluation: "correct_natural",
      english: "English D_2 by B.",
      filipino: "Filipino D_2 by B.",
    });

    const datasetBefore = await query(
      db,
      `select to_jsonb(e) row from public.dataset_entries e order by id`,
    );

    // Before removal: D_1 and D_2 are complete; D_3 is reserved by A so B cannot start a batch for D_3.
    const ATTEMPT_C = "VAL_cccccccccccccccccccccccccccccccc";
    await seedAttempt(ATTEMPT_C);
    expect(
      await query(db, `select entry_id from public.allocation_eligible_entries_v1($1) order by 1`, [
        ATTEMPT_C,
      ]),
    ).toEqual([{ entry_id: "D_3" }]);
    expect(
      await query(db, `select public.start_validation_batch_v2($1, $2, 5, 1800, now()) res`, [
        ATTEMPT_C,
        "BAT_cccccccccccccccccccccccccccccccc",
      ]),
    ).toEqual([{ res: { status: "busy" } }]);

    const codeA = (await getReference(ATTEMPT_A))!;
    const codeB = (await getReference(ATTEMPT_B))!;
    const previewA = (await previewWithdrawal(codeA, SESSION_DIGEST_1))!;
    const duplicatePreviewA = (await previewWithdrawal(codeA, SESSION_DIGEST_2))!;

    expect(await confirmWithdrawal(previewA.ticket, SESSION_DIGEST_1)).toBe("removed");
    expect(await query(db, "select validator_id from public.withdrawal_tickets")).toEqual([]);
    expect(await confirmWithdrawal(duplicatePreviewA.ticket, SESSION_DIGEST_2)).toBe("invalid");

    // Attempt A is completely gone across all tables; Attempt B and dataset are untouched.
    expect(await query(db, `select id from public.validators order by id`)).toEqual([
      { id: ATTEMPT_B },
      { id: ATTEMPT_C },
    ]);
    expect(
      await query(db, `select validator_id from public.validation_batches order by validator_id`),
    ).toEqual([{ validator_id: ATTEMPT_B }]);
    expect(await query(db, `select validator_id from public.validations order by id`)).toEqual([
      { validator_id: ATTEMPT_B },
      { validator_id: ATTEMPT_B },
    ]);
    expect(
      await query(
        db,
        `select count(*)::int n from public.validation_sessions where validator_id = $1`,
        [ATTEMPT_A],
      ),
    ).toEqual([{ n: 0 }]);
    expect(await query(db, `select validator_id from public.withdrawal_references`)).toEqual([
      { validator_id: ATTEMPT_B },
    ]);
    expect(
      await query(
        db,
        `select count(*)::int n from public.entry_reservations where validator_id = $1`,
        [ATTEMPT_A],
      ),
    ).toEqual([{ n: 0 }]);
    expect(
      await query(db, `select to_jsonb(e) row from public.dataset_entries e order by id`),
    ).toEqual(datasetBefore);
    expect(await getReference(ATTEMPT_A)).toBeNull();
    expect(await getReference(ATTEMPT_B)).toBe(codeB);
    expect(await previewWithdrawal(codeA, SESSION_DIGEST_1)).toBeNull();

    // Coverage refreshes: D_1 lost English translation so it is eligible again; D_2 stays complete via B;
    // D_3's reservation was released so C can allocate both D_1 and D_3.
    expect(
      await query(db, `select entry_id from public.allocation_eligible_entries_v1($1) order by 1`, [
        ATTEMPT_C,
      ]),
    ).toEqual([{ entry_id: "D_1" }, { entry_id: "D_3" }]);

    const startedC = await query<{ res: { status: string; total: number } }>(
      db,
      `select public.start_validation_batch_v2($1, $2, 5, 1800, now()) res`,
      [ATTEMPT_C, "BAT_cccccccccccccccccccccccccccccccc"],
    );
    expect(startedC[0]!.res).toMatchObject({ status: "started", total: 2 });

    // Late save against removed batch/attempt is refused cleanly and leaves no trace.
    expect(
      await submitAnswer({
        responseId: "R_late",
        batchId: BATCH_A1,
        entryId: "D_3",
      }),
    ).toEqual({ status: "refused", refusal_reason: "unknown_batch" });
    expect(
      await query(
        db,
        `select status, refusal_reason from public.submit_validation_response_v4('R_late', $1, 'D_3', 'correct_natural', null, null, null, now(), $2, $3, $4)`,
        [BATCH_A1, ATTEMPT_A, "a".repeat(64), "b".repeat(64)],
      ),
    ).toEqual([{ status: "refused", refusal_reason: "unknown_batch" }]);
    expect(
      await query(db, `select count(*)::int n from public.validations where validator_id = $1`, [
        ATTEMPT_A,
      ]),
    ).toEqual([{ n: 0 }]);
  });

  it("rolls back all deletions, ticket use, and audit log on database failure without partial removal", async () => {
    await seedDataset(["D_1", "D_2"]);
    await seedAttempt(ATTEMPT_A);
    await seedBatch(BATCH_A1, ATTEMPT_A, ["D_1", "D_2"]);
    await query(
      db,
      `select * from public.claim_entry_reservations($1, array['D_1', 'D_2'], 1800)`,
      [ATTEMPT_A],
    );
    await submitAnswer({ responseId: "R_a1", batchId: BATCH_A1, entryId: "D_1" });

    const codeA = (await getReference(ATTEMPT_A))!;
    const preview = (await previewWithdrawal(codeA, SESSION_DIGEST_1))!;
    const auditBefore = await query(
      db,
      `select count(*)::int n from public.withdrawal_audit_events`,
    );

    await applySql(
      db,
      `create function public.test_fail_validator_delete() returns trigger language plpgsql as $$
       begin raise exception 'simulated_db_failure'; end; $$;
       create trigger trg_test_fail_validator_delete
         before delete on public.validators
         for each row execute function public.test_fail_validator_delete();`,
      "install failure trigger",
    );

    try {
      await expect(confirmWithdrawal(preview.ticket, SESSION_DIGEST_1)).rejects.toThrow(
        /simulated_db_failure/,
      );
    } finally {
      await applySql(
        db,
        `drop trigger if exists trg_test_fail_validator_delete on public.validators;
         drop function if exists public.test_fail_validator_delete();`,
        "remove failure trigger",
      );
    }

    // All attempt rows, reservations, reference, unused ticket, and audit count remain intact.
    expect(await query(db, `select count(*)::int n from public.validators`)).toEqual([{ n: 1 }]);
    expect(await query(db, `select count(*)::int n from public.validations`)).toEqual([{ n: 1 }]);
    expect(await query(db, `select count(*)::int n from public.validation_batches`)).toEqual([
      { n: 1 },
    ]);
    expect(await query(db, `select count(*)::int n from public.entry_reservations`)).toEqual([
      { n: 1 },
    ]);
    expect(await query(db, `select count(*)::int n from public.withdrawal_references`)).toEqual([
      { n: 1 },
    ]);
    expect(await query(db, `select validator_id from public.withdrawal_tickets`)).toEqual([
      { validator_id: ATTEMPT_A },
    ]);
    expect(await query(db, `select count(*)::int n from public.withdrawal_audit_events`)).toEqual(
      auditBefore,
    );

    // The unconsumed ticket still succeeds once the database recovers.
    expect(await confirmWithdrawal(preview.ticket, SESSION_DIGEST_1)).toBe("removed");
  });

  it("records only minimal anonymous audit events and locks writes/allocation on sadino:attempt", async () => {
    await seedDataset(["D_1"]);
    await seedAttempt(ATTEMPT_A);
    await seedBatch(BATCH_A1, ATTEMPT_A, ["D_1"]);
    await submitAnswer({ responseId: "R_a1", batchId: BATCH_A1, entryId: "D_1" });

    const codeA = (await getReference(ATTEMPT_A))!;
    const preview = (await previewWithdrawal(codeA, SESSION_DIGEST_1))!;
    expect(await confirmWithdrawal(preview.ticket, SESSION_DIGEST_1)).toBe("removed");

    const auditCols = await query<{ column_name: string }>(
      db,
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'withdrawal_audit_events'
        order by ordinal_position`,
    );
    expect(auditCols.map((c) => c.column_name)).toEqual(["id", "occurred_at", "action", "outcome"]);

    const auditRows = await query<{ action: string; outcome: string }>(
      db,
      `select action, outcome from public.withdrawal_audit_events order by id`,
    );
    expect(auditRows).toEqual([
      { action: "preview_withdrawal", outcome: "found" },
      { action: "confirm_withdrawal", outcome: "removed" },
    ]);

    // Every RPC involved in attempt lifecycle serializes on sadino:attempt:.
    for (const fnName of [
      "withdrawal_reference",
      "preview_withdrawal",
      "confirm_withdrawal",
      "record_attempt_consent_v2",
      "allocate_validation_batch_v3",
      "allocate_validation_batch_v5",
      "allocate_validation_batch_v6",
      "renew_validation_batch_v1",
      "start_validation_batch_v1",
      "submit_validation_response_v3",
    ]) {
      const [{ prosrc }] = await query<{ prosrc: string }>(
        db,
        `select prosrc from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = $1`,
        [fnName],
      );
      expect(prosrc, `${fnName} must acquire sadino:attempt lock`).toContain("sadino:attempt:");
    }
  });

  it("keeps all withdrawal tables and RPCs strictly service_role only and denies anon/authenticated", async () => {
    const rpcs = [
      "withdrawal_reference(text)",
      "preview_withdrawal(text,text)",
      "confirm_withdrawal(text,text)",
    ];
    const tables = ["withdrawal_references", "withdrawal_tickets", "withdrawal_audit_events"];

    for (const sig of rpcs) {
      expect(
        await query(db, `select has_function_privilege('service_role', $1, 'EXECUTE') ok`, [
          `public.${sig}`,
        ]),
      ).toEqual([{ ok: true }]);
    }

    for (const role of ["anon", "authenticated"] as const) {
      for (const sig of rpcs) {
        expect(
          await query(db, `select has_function_privilege($1, $2, 'EXECUTE') ok`, [
            role,
            `public.${sig}`,
          ]),
        ).toEqual([{ ok: false }]);
      }
      for (const table of tables) {
        expect(
          await asRole(db, { role }, (tx) => tx.query(`select * from public.${table}`)),
        ).toMatchObject({ rows: [] });
        await expect(
          asRole(db, { role }, (tx) =>
            tx.query(
              `insert into public.withdrawal_audit_events (action, outcome) values ('confirm_withdrawal', 'invalid')`,
            ),
          ),
        ).rejects.toThrow(/permission denied|row-level security/);
      }
    }
  });
});
