import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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

const MIGRATION = "20261219010000_electronic_consent_v4.sql";
const V5_MIGRATION = "20261219030000_consent_retention_v5.sql";
const READINESS_MIGRATION = "20261218235959_withdrawal_readiness.sql";
const WITHDRAWAL_MIGRATION = "20261218010000_withdrawal_and_consent_v3.sql";

const CONSENT_V1 = "2026-10-21-v1";
const CONSENT_V2 = "2026-10-22-v2";
const CONSENT_V3 = "2026-12-18-v3";
const CONSENT_V4 = "2026-12-18-v4";

const ATTEMPT_A = "VAL_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ATTEMPT_B = "VAL_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const ATTEMPT_C = "VAL_cccccccccccccccccccccccccccccccc";
const ATTEMPT_D = "VAL_dddddddddddddddddddddddddddddddd";

const BATCH_A1 = "BAT_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BATCH_A2 = "BAT_11111111111111111111111111111111";
const BATCH_B1 = "BAT_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const BATCH_B2 = "BAT_22222222222222222222222222222222";
const BATCH_C1 = "BAT_cccccccccccccccccccccccccccccccc";

const ORIGIN = "a".repeat(64);
const ACTOR = "b".repeat(64);
const SESSION_DIGEST = createHash("sha256").update("researcher-session").digest("hex");

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  // Keep this suite on the v4 schema it was written to verify.
  await applyMigrationsUntil(db, V5_MIGRATION);
}, 120_000);

afterAll(async () => {
  await closeTestDatabase(db);
});

beforeEach(async () => {
  await truncateAll(db);
  await query(db, `insert into public.public_security_maintenance values (true, now())`);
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
  target: TestDatabase,
  validatorId: string,
  consentVersion: string | null,
  acceptedAt: string | null = consentVersion === null ? null : "2026-12-18T00:00:00Z",
  proficiency: string | null = "fluent",
): Promise<void> {
  await query(
    target,
    `insert into public.validators (id, ilocano_proficiency, consent_version, consent_accepted_at)
     values ($1, $2, $3, $4)`,
    [validatorId, proficiency, consentVersion, acceptedAt],
  );
}

async function seedBatch(
  target: TestDatabase,
  batchId: string,
  validatorId: string,
  entryIds: readonly string[],
): Promise<void> {
  await query(
    target,
    `insert into public.validation_batches (id, validator_id, created_at) values ($1, $2, now())`,
    [batchId, validatorId],
  );
  for (let i = 0; i < entryIds.length; i++) {
    await query(
      target,
      `insert into public.batch_entries (batch_id, dataset_entry_id, position) values ($1, $2, $3)`,
      [batchId, entryIds[i], i + 1],
    );
  }
}

describe("electronic consent v4 migration, history preservation, and withdrawal", () => {
  it("sorts after v3 withdrawal migrations and refuses cleanly when prerequisites are missing", async () => {
    const filenames = (await readMigrations()).map((m) => m.filename);
    const idx = filenames.indexOf(MIGRATION);
    expect(idx).toBeGreaterThan(filenames.indexOf(WITHDRAWAL_MIGRATION));
    expect(idx).toBeGreaterThan(filenames.indexOf(READINESS_MIGRATION));

    const migrationSql = (await readMigrations()).find((m) => m.filename === MIGRATION)!.sql;

    const emptyDb = await createTestDatabase();
    try {
      await expect(emptyDb.exec(migrationSql)).rejects.toThrow(
        /electronic_consent_v4 precondition: missing relation/,
      );
    } finally {
      await closeTestDatabase(emptyDb);
    }

    const noWithdrawalRpcDb = await createTestDatabase();
    try {
      await applyMigrationsUntil(noWithdrawalRpcDb, WITHDRAWAL_MIGRATION);
      await expect(noWithdrawalRpcDb.exec(migrationSql)).rejects.toThrow(
        /electronic_consent_v4 precondition: missing relation/,
      );
    } finally {
      await closeTestDatabase(noWithdrawalRpcDb);
    }
  }, 120_000);

  it("preserves historical consent receipts, answers, and withdrawal codes without fabricating acceptance", async () => {
    const legacy = await createTestDatabase();
    try {
      await applyMigrationsUntil(legacy, MIGRATION);
      await query(
        legacy,
        `insert into public.dataset_entries (id, category, instruction, source_payload, source_entry_id, category_name)
         values ('D_1', 'destination_only', 'Immutable instruction.', '{}', 1, 'Destination Only')`,
      );
      await seedAttempt(legacy, ATTEMPT_A, CONSENT_V3, "2026-12-18T01:00:00Z");
      await seedAttempt(legacy, ATTEMPT_B, CONSENT_V2, "2026-10-22T01:00:00Z");
      await seedAttempt(legacy, ATTEMPT_C, CONSENT_V1, "2026-10-21T01:00:00Z");
      await seedAttempt(legacy, ATTEMPT_D, null, null, "basic");

      await seedBatch(legacy, BATCH_A1, ATTEMPT_A, ["D_1"]);
      await seedBatch(legacy, BATCH_B1, ATTEMPT_B, ["D_1"]);
      await query(
        legacy,
        `insert into public.validations (id, validator_id, dataset_entry_id, batch_id, evaluation, english_translation)
         values ('R_a1', $1, 'D_1', $2, 'correct_natural', 'V3 English.'),
                ('R_b1', $3, 'D_1', $4, 'correct_natural', 'V2 English.')`,
        [ATTEMPT_A, BATCH_A1, ATTEMPT_B, BATCH_B1],
      );
      const [{ code: preExistingCode }] = await query<{ code: string }>(
        legacy,
        `select public.withdrawal_reference($1) as code`,
        [ATTEMPT_A],
      );
      expect(preExistingCode).toMatch(/^[0-9a-f]{32}$/);

      const beforeValidators = await query(
        legacy,
        `select to_jsonb(v) row from public.validators v order by id`,
      );
      const beforeValidations = await query(
        legacy,
        `select to_jsonb(v) row from public.validations v order by id`,
      );
      const beforeRefs = await query(
        legacy,
        `select to_jsonb(r) row from public.withdrawal_references r order by validator_id`,
      );

      await applyMigrationByName(legacy, MIGRATION);

      expect(
        await query(legacy, `select to_jsonb(v) row from public.validators v order by id`),
      ).toEqual(beforeValidators);
      expect(
        await query(legacy, `select to_jsonb(v) row from public.validations v order by id`),
      ).toEqual(beforeValidations);
      expect(
        await query(
          legacy,
          `select to_jsonb(r) row from public.withdrawal_references r order by validator_id`,
        ),
      ).toEqual(beforeRefs);
      expect(await query(legacy, `select count(*)::int n from public.consent_history`)).toEqual([
        { n: 0 },
      ]);

      // Readiness contracts remain intact after migration.
      expect(
        await query(
          legacy,
          `select public.allocation_readiness_v1() a1, public.allocation_readiness_v2() a2, public.withdrawal_readiness_v1() w1`,
        ),
      ).toEqual([
        {
          a1: "sadino-start-v1-allocation-v6",
          a2: "sadino-start-v2-transit-arrays-v1",
          w1: "sadino-withdrawal-v1",
        },
      ]);
    } finally {
      await closeTestDatabase(legacy);
    }
  }, 120_000);

  it("refuses stale consent writes and enforces 2026-12-18-v4 across all allocation, start, renewal, and submission paths", async () => {
    await seedDataset(["D_1", "D_2"]);
    await seedAttempt(db, ATTEMPT_A, CONSENT_V3, "2026-12-18T01:00:00Z");
    await seedAttempt(db, ATTEMPT_B, CONSENT_V2, "2026-10-22T01:00:00Z");
    await seedAttempt(db, ATTEMPT_C, null, null);
    await seedAttempt(db, ATTEMPT_D, CONSENT_V3, "2026-12-18T01:00:00Z", null);

    await seedBatch(db, BATCH_A1, ATTEMPT_A, ["D_1"]);
    await seedBatch(db, BATCH_B1, ATTEMPT_B, ["D_1"]);

    for (const staleAttempt of [ATTEMPT_A, ATTEMPT_B, ATTEMPT_C]) {
      for (const fn of [
        "allocate_validation_batch_v3",
        "allocate_validation_batch_v5",
        "allocate_validation_batch_v6",
      ]) {
        await expect(
          query(db, `select * from public.${fn}($1, $2, 5, 300, now())`, [staleAttempt, BATCH_A2]),
        ).rejects.toThrow("consent_required");
      }

      expect(
        await query(db, `select public.start_validation_batch_v1($1, $2, 5, 300, now()) res`, [
          staleAttempt,
          BATCH_A2,
        ]),
      ).toEqual([{ res: { status: "failed", reason: "consent_required" } }]);

      expect(
        await query(db, `select public.start_validation_batch_v2($1, $2, 5, 300, now()) res`, [
          staleAttempt,
          BATCH_A2,
        ]),
      ).toEqual([{ res: { status: "failed", reason: "consent_required" } }]);
    }

    expect(
      await query(db, `select public.renew_validation_batch_v1($1, $2, 300) ok`, [
        ATTEMPT_A,
        BATCH_A1,
      ]),
    ).toEqual([{ ok: false }]);
    expect(
      await query(db, `select public.renew_validation_batch_v1($1, $2, 300) ok`, [
        ATTEMPT_B,
        BATCH_B1,
      ]),
    ).toEqual([{ ok: false }]);

    expect(
      await query(
        db,
        `select status, refusal_reason from public.submit_validation_response_v3('R_stale_v3', $1, 'D_1', 'correct_natural', null, null, null, now())`,
        [BATCH_A1],
      ),
    ).toEqual([{ status: "refused", refusal_reason: "consent_required" }]);

    expect(
      await query(
        db,
        `select status, refusal_reason from public.submit_validation_response_v4('R_stale_v4', $1, 'D_1', 'correct_natural', null, null, null, now(), $2, $3, $4)`,
        [BATCH_A1, ATTEMPT_A, ORIGIN, ACTOR],
      ),
    ).toEqual([{ status: "refused", refusal_reason: "consent_required" }]);

    expect(
      await query(
        db,
        `select status, refusal_reason from public.submit_validation_response_v4('R_stale_v2', $1, 'D_1', 'correct_natural', null, null, null, now(), $2, $3, $4)`,
        [BATCH_B1, ATTEMPT_B, ORIGIN, ACTOR],
      ),
    ).toEqual([{ status: "refused", refusal_reason: "consent_required" }]);

    expect(await query(db, `select count(*)::int n from public.validations`)).toEqual([{ n: 0 }]);

    // Stale or blank consent writes are rejected without changing validators or consent_history.
    for (const badVersion of [CONSENT_V3, CONSENT_V2, CONSENT_V1, "", " ", null]) {
      await expect(
        query(db, `select public.record_attempt_consent_v2($1, $2, now())`, [
          ATTEMPT_A,
          badVersion,
        ]),
      ).rejects.toThrow("consent_required");
    }
    await expect(
      query(db, `select public.record_attempt_consent_v2($1, $2, null)`, [ATTEMPT_A, CONSENT_V4]),
    ).rejects.toThrow("consent_required");

    // Non-screened and absent attempts return their explicit statuses without mutating consent_history.
    expect(
      await query(db, `select public.record_attempt_consent_v2($1, $2, now()) res`, [
        ATTEMPT_D,
        CONSENT_V4,
      ]),
    ).toEqual([{ res: "not_screened" }]);
    expect(
      await query(db, `select public.record_attempt_consent_v2($1, $2, now()) res`, [
        "VAL_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        CONSENT_V4,
      ]),
    ).toEqual([{ res: "absent" }]);
    expect(
      await query(db, `select public.record_attempt_consent_v2(null, $1, now()) res`, [CONSENT_V4]),
    ).toEqual([{ res: "absent" }]);

    expect(await query(db, `select count(*)::int n from public.consent_history`)).toEqual([
      { n: 0 },
    ]);
    expect(
      await query(db, `select consent_version from public.validators where id = $1`, [ATTEMPT_A]),
    ).toEqual([{ consent_version: CONSENT_V3 }]);
  });

  it("allows saved attempts with stale or missing consent to retrieve or mint their private withdrawal code", async () => {
    await seedDataset(["D_1", "D_2"]);
    await seedAttempt(db, ATTEMPT_A, CONSENT_V3, "2026-12-18T01:00:00Z");
    await seedAttempt(db, ATTEMPT_B, CONSENT_V2, "2026-10-22T01:00:00Z");
    await seedAttempt(db, ATTEMPT_C, null, null);
    await seedAttempt(db, ATTEMPT_D, CONSENT_V3, "2026-12-18T01:00:00Z");

    await seedBatch(db, BATCH_A1, ATTEMPT_A, ["D_1"]);
    await seedBatch(db, BATCH_B1, ATTEMPT_B, ["D_1"]);
    await seedBatch(db, BATCH_C1, ATTEMPT_C, ["D_2"]);

    await query(
      db,
      `insert into public.validations (id, validator_id, dataset_entry_id, batch_id, evaluation, english_translation)
       values ('R_a1', $1, 'D_1', $2, 'correct_natural', 'Saved under v3.'),
              ('R_b1', $3, 'D_1', $4, 'cannot_evaluate', null),
              ('R_c1', $5, 'D_2', $6, 'correct_natural', 'Saved before consent.')`,
      [ATTEMPT_A, BATCH_A1, ATTEMPT_B, BATCH_B1, ATTEMPT_C, BATCH_C1],
    );

    // Pre-existing reference code survives stale consent.
    await query(
      db,
      `insert into public.withdrawal_references (validator_id, reference_code) values ($1, $2)`,
      [ATTEMPT_A, "0123456789abcdef0123456789abcdef"],
    );

    expect(await query(db, `select public.withdrawal_reference($1) code`, [ATTEMPT_A])).toEqual([
      { code: "0123456789abcdef0123456789abcdef" },
    ]);

    // Saved stale-consent attempts without a prior code can still mint and retrieve one on decline.
    const [{ code: codeB1 }] = await query<{ code: string | null }>(
      db,
      `select public.withdrawal_reference($1) code`,
      [ATTEMPT_B],
    );
    const [{ code: codeB2 }] = await query<{ code: string | null }>(
      db,
      `select public.withdrawal_reference($1) code`,
      [ATTEMPT_B],
    );
    expect(codeB1).toMatch(/^[0-9a-f]{32}$/);
    expect(codeB2).toBe(codeB1);

    const [{ code: codeC }] = await query<{ code: string | null }>(
      db,
      `select public.withdrawal_reference($1) code`,
      [ATTEMPT_C],
    );
    expect(codeC).toMatch(/^[0-9a-f]{32}$/);

    // Zero-answer attempt still receives null.
    expect(await query(db, `select public.withdrawal_reference($1) code`, [ATTEMPT_D])).toEqual([
      { code: null },
    ]);

    // A stale-consent attempt that declines renewal can still be withdrawn using its code.
    const [{ preview }] = await query<{
      preview: { ticket: string; batches: number; answers: number };
    }>(db, `select public.preview_withdrawal($1, $2) preview`, [codeB1, SESSION_DIGEST]);
    expect(preview).toMatchObject({ batches: 1, answers: 1 });
    expect(
      await query(db, `select public.confirm_withdrawal($1, $2) outcome`, [
        preview.ticket,
        SESSION_DIGEST,
      ]),
    ).toEqual([{ outcome: "removed" }]);
    expect(
      await query(db, `select count(*)::int n from public.validators where id = $1`, [ATTEMPT_B]),
    ).toEqual([{ n: 0 }]);
  });

  it("atomically archives prior receipts on renewal, handles repeated/concurrent renewals idempotently, and resumes work", async () => {
    await seedDataset(["D_1", "D_2", "D_3", "D_4"]);
    await seedAttempt(db, ATTEMPT_A, CONSENT_V3, "2026-12-18T01:00:00Z");
    await seedAttempt(db, ATTEMPT_B, null, null);
    await seedBatch(db, BATCH_A1, ATTEMPT_A, ["D_1", "D_2"]);
    await query(
      db,
      `insert into public.validations (id, validator_id, dataset_entry_id, batch_id, evaluation, english_translation)
       values ('R_a1', $1, 'D_1', $2, 'correct_natural', 'Prior v3 answer.')`,
      [ATTEMPT_A, BATCH_A1],
    );
    const [{ code: codeBefore }] = await query<{ code: string }>(
      db,
      `select public.withdrawal_reference($1) code`,
      [ATTEMPT_A],
    );

    // Renewal from v3 to v4 preserves prior receipt atomically before updating validators.
    expect(
      await query(db, `select public.record_attempt_consent_v2($1, $2, $3) res`, [
        ATTEMPT_A,
        CONSENT_V4,
        "2026-12-19T02:00:00Z",
      ]),
    ).toEqual([{ res: "accepted" }]);

    // Repeated sequential and concurrent renewals stay idempotent: keep first v4 timestamp & 1 history row.
    expect(
      await query(db, `select public.record_attempt_consent_v2($1, $2, $3) res`, [
        ATTEMPT_A,
        CONSENT_V4,
        "2026-12-19T03:00:00Z",
      ]),
    ).toEqual([{ res: "accepted" }]);

    const concurrent = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        query<{ res: string }>(db, `select public.record_attempt_consent_v2($1, $2, $3) res`, [
          ATTEMPT_A,
          CONSENT_V4,
          `2026-12-19T04:0${i}:00Z`,
        ]),
      ),
    );
    expect(concurrent.map((r) => r[0]!.res)).toEqual(Array(5).fill("accepted"));

    const [profileA] = await query<{ consent_version: string; accepted: string }>(
      db,
      `select consent_version, to_char(consent_accepted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') accepted
         from public.validators where id = $1`,
      [ATTEMPT_A],
    );
    expect(profileA).toEqual({
      consent_version: CONSENT_V4,
      accepted: "2026-12-19T02:00:00Z",
    });

    const historyA = await query<{
      validator_id: string;
      consent_version: string;
      accepted: string;
      superseded: string;
    }>(
      db,
      `select validator_id,
              consent_version,
              to_char(consent_accepted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') accepted,
              to_char(superseded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') superseded
         from public.consent_history
        where validator_id = $1
        order by id`,
      [ATTEMPT_A],
    );
    expect(historyA).toEqual([
      {
        validator_id: ATTEMPT_A,
        consent_version: CONSENT_V3,
        accepted: "2026-12-18T01:00:00Z",
        superseded: "2026-12-19T02:00:00Z",
      },
    ]);

    // Prior answers and withdrawal reference code survive renewal intact.
    expect(await query(db, `select public.withdrawal_reference($1) code`, [ATTEMPT_A])).toEqual([
      { code: codeBefore },
    ]);
    expect(
      await query(
        db,
        `select id, english_translation from public.validations where validator_id = $1`,
        [ATTEMPT_A],
      ),
    ).toEqual([{ id: "R_a1", english_translation: "Prior v3 answer." }]);

    // After renewal, resuming the existing batch, submitting remaining work, and starting a new batch all succeed.
    expect(
      await query(db, `select public.start_validation_batch_v2($1, $2, 5, 1800, now()) res`, [
        ATTEMPT_A,
        BATCH_A2,
      ]),
    ).toMatchObject([
      {
        res: {
          status: "resumed",
          batchId: BATCH_A1,
          position: 2,
          total: 2,
          completedCount: 1,
          entry: { id: "D_2" },
        },
      },
    ]);
    expect(
      await query(
        db,
        `select status, refusal_reason from public.submit_validation_response_v4('R_a2', $1, 'D_2', 'correct_natural', null, 'English D_2.', 'Filipino D_2.', now(), $2, $3, $4)`,
        [BATCH_A1, ATTEMPT_A, ORIGIN, ACTOR],
      ),
    ).toMatchObject([{ status: "recorded", refusal_reason: null }]);

    expect(
      await query(db, `select public.start_validation_batch_v2($1, $2, 1, 1800, now()) res`, [
        ATTEMPT_A,
        BATCH_A2,
      ]),
    ).toMatchObject([
      {
        res: {
          status: "started",
          batchId: BATCH_A2,
          position: 1,
          total: 1,
        },
      },
    ]);

    // Unconsented attempt accepting v4 for the first time inserts no consent_history row.
    expect(
      await query(db, `select public.record_attempt_consent_v2($1, $2, $3) res`, [
        ATTEMPT_B,
        CONSENT_V4,
        "2026-12-19T05:00:00Z",
      ]),
    ).toEqual([{ res: "accepted" }]);
    expect(
      await query(
        db,
        `select count(*)::int n from public.consent_history where validator_id = $1`,
        [ATTEMPT_B],
      ),
    ).toEqual([{ n: 0 }]);

    // Allocate v3/v5/v6 also accept v4.
    await seedAttempt(db, ATTEMPT_C, CONSENT_V4, "2026-12-19T05:00:00Z");
    expect(
      await query(
        db,
        `select entry_id from public.allocate_validation_batch_v5($1, $2, 1, 300, now())`,
        [ATTEMPT_B, BATCH_B2],
      ),
    ).toHaveLength(1);
    expect(
      await query(
        db,
        `select entry_id from public.allocate_validation_batch_v3($1, $2, 1, 300, now())`,
        [ATTEMPT_C, BATCH_C1],
      ),
    ).toHaveLength(1);
  });

  it("removes consent_history on confirmed withdrawal, rolls back cleanly on DB failure, and isolates other attempts", async () => {
    await seedDataset(["D_1", "D_2"]);
    await seedAttempt(db, ATTEMPT_A, CONSENT_V3, "2026-12-18T01:00:00Z");
    await seedAttempt(db, ATTEMPT_B, CONSENT_V2, "2026-10-22T01:00:00Z");
    await seedBatch(db, BATCH_A1, ATTEMPT_A, ["D_1"]);
    await seedBatch(db, BATCH_B1, ATTEMPT_B, ["D_2"]);

    await query(db, `select public.record_attempt_consent_v2($1, $2, '2026-12-19T01:00:00Z')`, [
      ATTEMPT_A,
      CONSENT_V4,
    ]);
    await query(db, `select public.record_attempt_consent_v2($1, $2, '2026-12-19T01:00:00Z')`, [
      ATTEMPT_B,
      CONSENT_V4,
    ]);
    await query(
      db,
      `select status from public.submit_validation_response_v3('R_a1', $1, 'D_1', 'correct_natural', null, 'English.', null, now())`,
      [BATCH_A1],
    );
    await query(
      db,
      `select status from public.submit_validation_response_v3('R_b1', $1, 'D_2', 'correct_natural', null, 'English.', null, now())`,
      [BATCH_B1],
    );

    const [{ code: codeA }] = await query<{ code: string }>(
      db,
      `select public.withdrawal_reference($1) code`,
      [ATTEMPT_A],
    );
    const [{ preview }] = await query<{ preview: { ticket: string } }>(
      db,
      `select public.preview_withdrawal($1, $2) preview`,
      [codeA, SESSION_DIGEST],
    );

    // DB failure during confirm_withdrawal rolls back consent_history deletion atomically.
    await applySql(
      db,
      `create function public.test_fail_validator_delete_v4() returns trigger language plpgsql as $$
       begin raise exception 'simulated_v4_failure'; end; $$;
       create trigger trg_test_fail_validator_delete_v4
         before delete on public.validators
         for each row execute function public.test_fail_validator_delete_v4();`,
      "install failure trigger",
    );
    try {
      await expect(
        query(db, `select public.confirm_withdrawal($1, $2)`, [preview.ticket, SESSION_DIGEST]),
      ).rejects.toThrow(/simulated_v4_failure/);
    } finally {
      await applySql(
        db,
        `drop trigger if exists trg_test_fail_validator_delete_v4 on public.validators;
         drop function if exists public.test_fail_validator_delete_v4();`,
        "remove failure trigger",
      );
    }

    expect(
      await query(db, `select validator_id from public.consent_history order by validator_id`),
    ).toEqual([{ validator_id: ATTEMPT_A }, { validator_id: ATTEMPT_B }]);

    // Once DB recovers, unconsumed ticket removes Attempt A's consent_history and leaves Attempt B's intact.
    expect(
      await query(db, `select public.confirm_withdrawal($1, $2) outcome`, [
        preview.ticket,
        SESSION_DIGEST,
      ]),
    ).toEqual([{ outcome: "removed" }]);
    expect(
      await query(db, `select validator_id, consent_version from public.consent_history`),
    ).toEqual([{ validator_id: ATTEMPT_B, consent_version: CONSENT_V2 }]);
  });

  it("keeps public.consent_history strictly service_role only, constrained, and compatible with manual progress reset", async () => {
    await seedAttempt(db, ATTEMPT_A, CONSENT_V3, "2026-12-18T01:00:00Z");
    await seedDataset(["D_1"]);

    // Service role can execute renewal and read consent_history.
    expect(
      await asRole(db, { role: "service_role" }, async (tx) => {
        const res = await tx.query<{ res: string }>(
          `select public.record_attempt_consent_v2($1, $2, '2026-12-19T01:00:00Z') res`,
          [ATTEMPT_A, CONSENT_V4],
        );
        const hist = await tx.query<{ consent_version: string }>(
          `select consent_version from public.consent_history where validator_id = $1`,
          [ATTEMPT_A],
        );
        return { res: res.rows, hist: hist.rows };
      }),
    ).toEqual({
      res: [{ res: "accepted" }],
      hist: [{ consent_version: CONSENT_V3 }],
    });

    // Anon and authenticated cannot see rows or mutate consent_history.
    for (const role of ["anon", "authenticated"] as const) {
      expect(
        await asRole(db, { role }, (tx) => tx.query(`select * from public.consent_history`)),
      ).toMatchObject({ rows: [] });
      await expect(
        asRole(db, { role }, (tx) =>
          tx.query(
            `insert into public.consent_history (validator_id, consent_version, consent_accepted_at)
             values ($1, $2, now())`,
            [ATTEMPT_A, CONSENT_V3],
          ),
        ),
      ).rejects.toThrow(/permission denied|row-level security/);
    }

    // Blank/Unicode-whitespace values are rejected by CHECK constraints.
    for (const blank of ["", " \t\n", "\u2003", "\ufeff"]) {
      await expect(
        query(
          db,
          `insert into public.consent_history (validator_id, consent_version, consent_accepted_at)
           values ($1, $2, now())`,
          [blank, CONSENT_V3],
        ),
      ).rejects.toThrow(/consent_history_validator_id_not_blank/);
      await expect(
        query(
          db,
          `insert into public.consent_history (validator_id, consent_version, consent_accepted_at)
           values ($1, $2, now())`,
          [ATTEMPT_A, blank],
        ),
      ).rejects.toThrow(/consent_history_version_not_blank/);
    }

    // All updated consent/attempt RPCs continue acquiring sadino:attempt lock.
    for (const fnName of [
      "record_attempt_consent_v2",
      "allocate_validation_batch_v3",
      "allocate_validation_batch_v5",
      "allocate_validation_batch_v6",
      "renew_validation_batch_v1",
      "start_validation_batch_v1",
      "submit_validation_response_v3",
      "confirm_withdrawal",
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

    // Manual progress reset script remains compatible when consent_history holds rows.
    const resetSql = readFileSync("supabase/scripts/reset-validation-progress.sql", "utf8");
    await db.exec(`set sadino.reset_validation_progress = 'CONFIRM_RESET_VALIDATION_PROGRESS'`);
    await db.exec(resetSql);
    expect(await query(db, `select count(*)::int n from public.validators`)).toEqual([{ n: 0 }]);
    expect(await query(db, `select count(*)::int n from public.dataset_entries`)).toEqual([
      { n: 1 },
    ]);
  });
});
