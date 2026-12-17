import { expect, it } from "vitest";
import { applyMigrations } from "./support/migrations";
import { asRole, closeTestDatabase, createTestDatabase, query } from "./support/pglite";

it("blocks deployment if a withdrawal RPC becomes public", async () => {
  const db = await createTestDatabase();
  try {
    await applyMigrations(db);
    const probe = "select withdrawal_readiness_v1() as contract";
    expect(await asRole(db, { role: "service_role" }, (tx) => tx.query(probe))).toMatchObject({
      rows: [{ contract: "sadino-withdrawal-v1" }],
    });
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(db, { role }, (tx) => tx.query(probe))).rejects.toThrow(
        /permission denied/,
      );
    }
    await db.exec("grant execute on function confirm_withdrawal(text,text) to anon");
    await expect(query(db, probe)).rejects.toThrow(/withdrawal permissions are not ready/);
  } finally {
    await closeTestDatabase(db);
  }
}, 120000);
