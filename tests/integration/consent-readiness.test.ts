import { expect, it } from "vitest";
import { readMigrations } from "./support/migrations";
import {
  asRole,
  closeTestDatabase,
  createTestDatabase,
  grantPublicPrivileges,
  query,
} from "./support/pglite";

it("refuses a release when receipt history has public grants", async () => {
  const db = await createTestDatabase();
  try {
    // Apply default grants first so later explicit revocations survive the test setup.
    await grantPublicPrivileges(db);
    for (const migration of await readMigrations()) {
      await db.transaction(async (tx) => {
        await tx.exec(migration.sql);
      });
    }
    const probe = "select consent_readiness_v5() as contract";
    expect(await asRole(db, { role: "service_role" }, (tx) => tx.query(probe))).toMatchObject({
      rows: [{ contract: "sadino-consent-v5" }],
    });
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(db, { role }, (tx) => tx.query(probe))).rejects.toThrow(
        /permission denied/,
      );
    }
    await db.exec("grant select on public.consent_history to authenticated");
    await expect(query(db, probe)).rejects.toThrow(/consent history or renewal is not ready/);
  } finally {
    await closeTestDatabase(db);
  }
}, 120000);
