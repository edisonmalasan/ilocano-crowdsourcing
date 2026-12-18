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
  grantPublicPrivileges,
  query,
  truncateAll,
  type TestDatabase,
} from "./support/pglite";

const V4_MIGRATION = "20261219010000_electronic_consent_v4.sql";
const V4_READINESS_MIGRATION = "20261219020000_consent_readiness.sql";
const V5_MIGRATION = "20261219030000_consent_retention_v5.sql";

const CONSENT_V1 = "2026-10-21-v1";
const CONSENT_V2 = "2026-10-22-v2";
const CONSENT_V3 = "2026-12-18-v3";
const CONSENT_V4 = "2026-12-18-v4";
const CONSENT_V5 = "2026-12-18-v5";

const ATTEMPT_A = "VAL_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ATTEMPT_B = "VAL_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const ATTEMPT_C = "VAL_cccccccccccccccccccccccccccccccc";
const ATTEMPT_D = "VAL_dddddddddddddddddddddddddddddddd";
const ATTEMPT_E = "VAL_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

const BATCH_A1 = "BAT_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BATCH_A2 = "BAT_11111111111111111111111111111111";
const BATCH_B1 = "BAT_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const BATCH_B2 = "BAT_22222222222222222222222222222222";
const BATCH_C1 = "BAT_cccccccccccccccccccccccccccccccc";

const ORIGIN = "a".repeat(64);
const ACTOR = "b".repeat(64);
const SESSION_DIGEST = createHash("sha256").update("researcher-session-v5").digest("hex");

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  await applyMigrations(db);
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

describe("consent retention v5 migration, readiness fail-closed, renewal, and withdrawal", () => {
  it("sorts after v4 migrations and refuses cleanly when prerequisites are missing", async () => {
    const filenames = (await readMigrations()).map((m) => m.filename);
    const idx = filenames.indexOf(V5_MIGRATION);
    expect(idx).toBeGreaterThan(filenames.indexOf(V4_MIGRATION));
    expect(idx).toBeGreaterThan(filenames.indexOf(V4_READINESS_MIGRATION));

    const migrationSql = (await readMigrations()).find((m) => m.filename === V5_MIGRATION)!.sql;

    const emptyDb = await createTestDatabase();
    try {
      await expect(emptyDb.exec(migrationSql)).rejects.toThrow(
        /consent_retention_v5 precondition: missing relation/,
      );
    } finally {
      await closeTestDatabase(emptyDb);
    }

    const noV4ReadinessDb = await createTestDatabase();
    try {
      await applyMigrationsUntil(noV4ReadinessDb, V4_READINESS_MIGRATION);
      await expect(noV4ReadinessDb.exec(migrationSql)).rejects.toThrow(
        /consent_retention_v5 precondition: required prior RPCs are not installed/,
      );
    } finally {
      await closeTestDatabase(noV4ReadinessDb);
    }
  }, 120_000);

  it("preserves prior receipts, history, responses, and withdrawal codes while failing closed on old v4 readiness", async () => {
    const legacy = await createTestDatabase();
    try {
      // Apply Supabase default grants before migrations so explicit revocations survive setup.
      await grantPublicPrivileges(legacy);
      const allMigrations = await readMigrations();
      const v5Index = allMigrations.findIndex((m) => m.filename === V5_MIGRATION);
      expect(v5Index).toBeGreaterThan(0);
      for (const migration of allMigrations.slice(0, v5Index)) {
        await legacy.transaction(async (tx) => {
          await tx.exec(migration.sql);
        });
      }
      await query(
        legacy,
        `insert into public.dataset_entries (id, category, instruction, source_payload, source_entry_id, category_name)
         values ('D_1', 'destination_only', 'Immutable instruction.', '{}', 1, 'Destination Only')`,
      );
      await seedAttempt(legacy, ATTEMPT_A, CONSENT_V3, "2026-12-18T01:00:00Z");
      await seedAttempt(legacy, ATTEMPT_B, CONSENT_V2, "2026-10-22T01:00:00Z");
      await seedAttempt(legacy, ATTEMPT_C, CONSENT_V1, "2026-10-21T01:00:00Z");
      await seedAttempt(legacy, ATTEMPT_D, null, null, "basic");

      // Attempt A renews from v3 to v4 before the v5 migration, creating a consent_history row.
      await query(legacy, `select public.record_attempt_consent_v2($1, $2, $3)`, [
        ATTEMPT_A,
        CONSENT_V4,
        "2026-12-18T12:00:00Z",
      ]);

      await seedBatch(legacy, BATCH_A1, ATTEMPT_A, ["D_1"]);
      await seedBatch(legacy, BATCH_B1, ATTEMPT_B, ["D_1"]);
      await query(
        legacy,
        `insert into public.validations (id, validator_id, dataset_entry_id, batch_id, evaluation, english_translation)
         values ('R_a1', $1, 'D_1', $2, 'correct_natural', 'V4 English.'),
                ('R_b1', $3, 'D_1', $4, 'correct_natural', 'V2 English.')`,
        [ATTEMPT_A, BATCH_A1, ATTEMPT_B, BATCH_B1],
      );
      const [{ code: preExistingCode }] = await query<{ code: string }>(
        legacy,
        `select public.withdrawal_reference($1) as code`,
        [ATTEMPT_A],
      );
      expect(preExistingCode).toMatch(/^[0-9a-f]{32}$/);

      // Before v5, v4 readiness succeeds.
      expect(await query(legacy, `select public.consent_readiness_v4() c`)).toEqual([
        { c: "sadino-consent-v4" },
      ]);

      const beforeValidators = await query(
        legacy,
        `select to_jsonb(v) row from public.validators v order by id`,
      );
      const beforeHistory = await query(
        legacy,
        `select to_jsonb(h) row from public.consent_history h order by id`,
      );
      const beforeValidations = await query(
        legacy,
        `select to_jsonb(v) row from public.validations v order by id`,
      );
      const beforeRefs = await query(
        legacy,
        `select to_jsonb(r) row from public.withdrawal_references r order by validator_id`,
      );

      await applyMigrationByName(legacy, V5_MIGRATION);

      expect(
        await query(legacy, `select to_jsonb(v) row from public.validators v order by id`),
      ).toEqual(beforeValidators);
      expect(
        await query(legacy, `select to_jsonb(h) row from public.consent_history h order by id`),
      ).toEqual(beforeHistory);
      expect(
        await query(legacy, `select to_jsonb(v) row from public.validations v order by id`),
      ).toEqual(beforeValidations);
      expect(
        await query(
          legacy,
          `select to_jsonb(r) row from public.withdrawal_references r order by validator_id`,
        ),
      ).toEqual(beforeRefs);

      // v5 readiness passes and upstream allocation/withdrawal contracts remain intact.
      expect(
        await query(
          legacy,
          `select public.allocation_readiness_v1() a1, public.allocation_readiness_v2() a2, public.withdrawal_readiness_v1() w1, public.consent_readiness_v5() c5`,
        ),
      ).toEqual([
        {
          a1: "sadino-start-v1-allocation-v6",
          a2: "sadino-start-v2-transit-arrays-v1",
          w1: "sadino-withdrawal-v1",
          c5: "sadino-consent-v5",
        },
      ]);

      // Old v4 readiness fails closed after v5 migration.
      await expect(query(legacy, `select public.consent_readiness_v4()`)).rejects.toThrow(
        /consent history or renewal is not ready/,
      );
    } finally {
      await closeTestDatabase(legacy);
    }
  }, 120_000);

  it("exposes consent_readiness_v5() to service_role only and fails closed when privileges or v5 checks drift", async () => {
    const fresh = await createTestDatabase();
    try {
      await grantPublicPrivileges(fresh);
      for (const migration of await readMigrations()) {
        await fresh.transaction(async (tx) => {
          await tx.exec(migration.sql);
        });
      }

      const probeV5 = "select public.consent_readiness_v5() as contract";
      expect(
        await asRole(fresh, { role: "service_role" }, (tx) => tx.query(probeV5)),
      ).toMatchObject({
        rows: [{ contract: "sadino-consent-v5" }],
      });

      for (const role of ["anon", "authenticated"] as const) {
        await expect(asRole(fresh, { role }, (tx) => tx.query(probeV5))).rejects.toThrow(
          /permission denied/,
        );
        await expect(
          asRole(fresh, { role }, (tx) => tx.query("select public.consent_readiness_v4()")),
        ).rejects.toThrow(/permission denied/);
      }

      await expect(
        asRole(fresh, { role: "service_role" }, (tx) =>
          tx.query("select public.consent_readiness_v4()"),
        ),
      ).rejects.toThrow(/consent history or renewal is not ready/);

      // Fails closed if an RPC becomes callable by anon.
      await fresh.exec(
        "grant execute on function public.allocate_validation_batch_v6(text,text,integer,integer,timestamptz) to anon",
      );
      await expect(query(fresh, probeV5)).rejects.toThrow(
        /consent history or renewal is not ready/,
      );

      await fresh.exec(
        "revoke execute on function public.allocate_validation_batch_v6(text,text,integer,integer,timestamptz) from anon",
      );
      expect(await query(fresh, probeV5)).toEqual([{ contract: "sadino-consent-v5" }]);

      // Fails closed if consent_history gets a public grant.
      await fresh.exec("grant select on public.consent_history to authenticated");
      await expect(query(fresh, probeV5)).rejects.toThrow(
        /consent history or renewal is not ready/,
      );
    } finally {
      await closeTestDatabase(fresh);
    }
  }, 120_000);

  it("refuses stale v4/v3/v2/null consent across allocation, start, renewal, and submission paths", async () => {
    await seedDataset(["D_1", "D_2"]);
    await seedAttempt(db, ATTEMPT_A, CONSENT_V4, "2026-12-18T12:00:00Z");
    await seedAttempt(db, ATTEMPT_B, CONSENT_V3, "2026-12-18T01:00:00Z");
    await seedAttempt(db, ATTEMPT_C, CONSENT_V2, "2026-10-22T01:00:00Z");
    await seedAttempt(db, ATTEMPT_D, null, null);
    await seedAttempt(db, ATTEMPT_E, CONSENT_V4, "2026-12-18T12:00:00Z", null);

    await seedBatch(db, BATCH_A1, ATTEMPT_A, ["D_1"]);
    await seedBatch(db, BATCH_B1, ATTEMPT_B, ["D_1"]);

    for (const staleAttempt of [ATTEMPT_A, ATTEMPT_B, ATTEMPT_C, ATTEMPT_D]) {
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
        `select status, refusal_reason from public.submit_validation_response_v3('R_stale_v4_3', $1, 'D_1', 'correct_natural', null, null, null, now())`,
        [BATCH_A1],
      ),
    ).toEqual([{ status: "refused", refusal_reason: "consent_required" }]);

    expect(
      await query(
        db,
        `select status, refusal_reason from public.submit_validation_response_v4('R_stale_v4_4', $1, 'D_1', 'correct_natural', null, null, null, now(), $2, $3, $4)`,
        [BATCH_A1, ATTEMPT_A, ORIGIN, ACTOR],
      ),
    ).toEqual([{ status: "refused", refusal_reason: "consent_required" }]);

    expect(
      await query(
        db,
        `select status, refusal_reason from public.submit_validation_response_v4('R_stale_v3_4', $1, 'D_1', 'correct_natural', null, null, null, now(), $2, $3, $4)`,
        [BATCH_B1, ATTEMPT_B, ORIGIN, ACTOR],
      ),
    ).toEqual([{ status: "refused", refusal_reason: "consent_required" }]);

    expect(await query(db, `select count(*)::int n from public.validations`)).toEqual([{ n: 0 }]);

    for (const badVersion of [CONSENT_V4, CONSENT_V3, CONSENT_V2, CONSENT_V1, "", " ", null]) {
      await expect(
        query(db, `select public.record_attempt_consent_v2($1, $2, now())`, [
          ATTEMPT_A,
          badVersion,
        ]),
      ).rejects.toThrow("consent_required");
    }
    await expect(
      query(db, `select public.record_attempt_consent_v2($1, $2, null)`, [ATTEMPT_A, CONSENT_V5]),
    ).rejects.toThrow("consent_required");

    expect(
      await query(db, `select public.record_attempt_consent_v2($1, $2, now()) res`, [
        ATTEMPT_E,
        CONSENT_V5,
      ]),
    ).toEqual([{ res: "not_screened" }]);
    expect(
      await query(db, `select public.record_attempt_consent_v2($1, $2, now()) res`, [
        "VAL_ffffffffffffffffffffffffffffffff",
        CONSENT_V5,
      ]),
    ).toEqual([{ res: "absent" }]);
    expect(
      await query(db, `select public.record_attempt_consent_v2(null, $1, now()) res`, [CONSENT_V5]),
    ).toEqual([{ res: "absent" }]);

    expect(await query(db, `select count(*)::int n from public.consent_history`)).toEqual([
      { n: 0 },
    ]);
    expect(
      await query(db, `select consent_version from public.validators where id = $1`, [ATTEMPT_A]),
    ).toEqual([{ consent_version: CONSENT_V4 }]);
  });

  it("accumulates multi-version consent_history on v4->v5 renewal, stays idempotent, preserves work, and resumes batches", async () => {
    await seedDataset(["D_1", "D_2", "D_3", "D_4"]);
    await seedAttempt(db, ATTEMPT_A, CONSENT_V4, "2026-12-18T12:00:00Z");
    await query(
      db,
      `insert into public.consent_history (validator_id, consent_version, consent_accepted_at, superseded_at)
       values ($1, $2, '2026-12-18T01:00:00Z', '2026-12-18T12:00:00Z')`,
      [ATTEMPT_A, CONSENT_V3],
    );
    await seedAttempt(db, ATTEMPT_B, null, null);
    await seedBatch(db, BATCH_A1, ATTEMPT_A, ["D_1", "D_2"]);
    await query(
      db,
      `insert into public.validations (id, validator_id, dataset_entry_id, batch_id, evaluation, english_translation)
       values ('R_a1', $1, 'D_1', $2, 'correct_natural', 'Prior v4 answer.')`,
      [ATTEMPT_A, BATCH_A1],
    );
    const [{ code: codeBefore }] = await query<{ code: string }>(
      db,
      `select public.withdrawal_reference($1) code`,
      [ATTEMPT_A],
    );

    // Renew v4 -> v5: preserves existing v3 history row and appends v4 receipt atomically.
    expect(
      await query(db, `select public.record_attempt_consent_v2($1, $2, $3) res`, [
        ATTEMPT_A,
        CONSENT_V5,
        "2026-12-19T03:00:00Z",
      ]),
    ).toEqual([{ res: "accepted" }]);

    // Repeated sequential and concurrent v5 calls stay idempotent.
    expect(
      await query(db, `select public.record_attempt_consent_v2($1, $2, $3) res`, [
        ATTEMPT_A,
        CONSENT_V5,
        "2026-12-19T04:00:00Z",
      ]),
    ).toEqual([{ res: "accepted" }]);

    const concurrent = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        query<{ res: string }>(db, `select public.record_attempt_consent_v2($1, $2, $3) res`, [
          ATTEMPT_A,
          CONSENT_V5,
          `2026-12-19T05:0${i}:00Z`,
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
      consent_version: CONSENT_V5,
      accepted: "2026-12-19T03:00:00Z",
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
        superseded: "2026-12-18T12:00:00Z",
      },
      {
        validator_id: ATTEMPT_A,
        consent_version: CONSENT_V4,
        accepted: "2026-12-18T12:00:00Z",
        superseded: "2026-12-19T03:00:00Z",
      },
    ]);

    // Prior answers and withdrawal reference survive renewal intact.
    expect(await query(db, `select public.withdrawal_reference($1) code`, [ATTEMPT_A])).toEqual([
      { code: codeBefore },
    ]);
    expect(
      await query(
        db,
        `select id, english_translation from public.validations where validator_id = $1`,
        [ATTEMPT_A],
      ),
    ).toEqual([{ id: "R_a1", english_translation: "Prior v4 answer." }]);

    // After v5 renewal, resuming and submitting the remaining entry and starting a new batch succeed.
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

    // Fresh attempt accepting v5 for the first time writes no consent_history row.
    expect(
      await query(db, `select public.record_attempt_consent_v2($1, $2, $3) res`, [
        ATTEMPT_B,
        CONSENT_V5,
        "2026-12-19T06:00:00Z",
      ]),
    ).toEqual([{ res: "accepted" }]);
    expect(
      await query(
        db,
        `select count(*)::int n from public.consent_history where validator_id = $1`,
        [ATTEMPT_B],
      ),
    ).toEqual([{ n: 0 }]);

    await seedAttempt(db, ATTEMPT_C, CONSENT_V5, "2026-12-19T06:00:00Z");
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

  it("preserves withdrawal for stale v4 and renewed v5 attempts, cleans up history atomically, and adds no archive automation", async () => {
    await seedDataset(["D_1", "D_2"]);
    await seedAttempt(db, ATTEMPT_A, CONSENT_V4, "2026-12-18T12:00:00Z");
    await seedAttempt(db, ATTEMPT_B, CONSENT_V4, "2026-12-18T12:00:00Z");
    await query(
      db,
      `insert into public.consent_history (validator_id, consent_version, consent_accepted_at, superseded_at)
       values ($1, $2, '2026-12-18T01:00:00Z', '2026-12-18T12:00:00Z')`,
      [ATTEMPT_A, CONSENT_V3],
    );
    await seedBatch(db, BATCH_A1, ATTEMPT_A, ["D_1"]);
    await seedBatch(db, BATCH_B1, ATTEMPT_B, ["D_2"]);

    // Attempt A renews to v5; Attempt B stays on stale v4 and declines renewal.
    await query(db, `select public.record_attempt_consent_v2($1, $2, '2026-12-19T03:00:00Z')`, [
      ATTEMPT_A,
      CONSENT_V5,
    ]);
    await query(
      db,
      `select status from public.submit_validation_response_v3('R_a1', $1, 'D_1', 'correct_natural', null, 'English A.', null, now())`,
      [BATCH_A1],
    );
    await query(
      db,
      `insert into public.validations (id, validator_id, dataset_entry_id, batch_id, evaluation, english_translation)
       values ('R_b1', $1, 'D_2', $2, 'correct_natural', 'Saved under v4.')`,
      [ATTEMPT_B, BATCH_B1],
    );

    const [{ code: codeA }] = await query<{ code: string }>(
      db,
      `select public.withdrawal_reference($1) code`,
      [ATTEMPT_A],
    );
    const [{ code: codeB }] = await query<{ code: string }>(
      db,
      `select public.withdrawal_reference($1) code`,
      [ATTEMPT_B],
    );
    expect(codeA).toMatch(/^[0-9a-f]{32}$/);
    expect(codeB).toMatch(/^[0-9a-f]{32}$/);

    // Stale v4 attempt B withdraws cleanly without renewing consent.
    const [{ preview: previewB }] = await query<{
      preview: { ticket: string; batches: number; answers: number };
    }>(db, `select public.preview_withdrawal($1, $2) preview`, [codeB, SESSION_DIGEST]);
    expect(previewB).toMatchObject({ batches: 1, answers: 1 });
    expect(
      await query(db, `select public.confirm_withdrawal($1, $2) outcome`, [
        previewB.ticket,
        SESSION_DIGEST,
      ]),
    ).toEqual([{ outcome: "removed" }]);
    expect(
      await query(db, `select count(*)::int n from public.validators where id = $1`, [ATTEMPT_B]),
    ).toEqual([{ n: 0 }]);

    // Renewed v5 attempt A still has its v3 + v4 history intact until withdrawn.
    expect(
      await query(
        db,
        `select consent_version from public.consent_history where validator_id = $1 order by id`,
        [ATTEMPT_A],
      ),
    ).toEqual([{ consent_version: CONSENT_V3 }, { consent_version: CONSENT_V4 }]);

    const [{ preview: previewA }] = await query<{ preview: { ticket: string } }>(
      db,
      `select public.preview_withdrawal($1, $2) preview`,
      [codeA, SESSION_DIGEST],
    );
    expect(
      await query(db, `select public.confirm_withdrawal($1, $2) outcome`, [
        previewA.ticket,
        SESSION_DIGEST,
      ]),
    ).toEqual([{ outcome: "removed" }]);
    expect(await query(db, `select count(*)::int n from public.consent_history`)).toEqual([
      { n: 0 },
    ]);

    // No triggers/archive automation added on validators, validations, or consent_history.
    const triggers = await query<{ tgname: string }>(
      db,
      `select tgname
         from pg_trigger t
         join pg_class c on c.oid = t.tgrelid
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and not t.tgisinternal
          and c.relname in ('validators', 'validations', 'consent_history')`,
    );
    expect(triggers).toEqual([]);

    // Reset script remains compatible.
    const resetSql = readFileSync("supabase/scripts/reset-validation-progress.sql", "utf8");
    await db.exec(`set sadino.reset_validation_progress = 'CONFIRM_RESET_VALIDATION_PROGRESS'`);
    await db.exec(resetSql);
    expect(await query(db, `select count(*)::int n from public.dataset_entries`)).toEqual([
      { n: 2 },
    ]);
  });
});
