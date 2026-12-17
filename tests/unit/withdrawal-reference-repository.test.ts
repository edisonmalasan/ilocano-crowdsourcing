import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { RepositoryError } from "@/lib/repositories";
import type { SupabaseClientLike } from "@/lib/repositories/supabase/client";
import { SupabaseWithdrawalReferenceRepository } from "@/lib/repositories/supabase/withdrawal-reference";

const VALIDATOR_ID = "VAL_0123456789abcdef0123456789abcdef";
const REFERENCE_CODE = "fedcba9876543210fedcba9876543210";

describe("SupabaseWithdrawalReferenceRepository", () => {
  it("declares server-only as its first import", () => {
    const source = readFileSync(
      fileURLToPath(
        new URL("../../src/lib/repositories/supabase/withdrawal-reference.ts", import.meta.url),
      ),
      "utf8",
    );
    const firstImport = /^\s*import\s+["'][^"']+["'];?/m.exec(source)?.[0];
    expect(firstImport).toBe('import "server-only";');
  });

  it("calls withdrawal_reference(p_validator_id) and returns the 32-hex code", async () => {
    const rpc = vi.fn(async () => ({ data: REFERENCE_CODE, error: null }));
    const from = vi.fn(() => {
      throw new Error("Must use the withdrawal_reference RPC");
    });
    const repo = new SupabaseWithdrawalReferenceRepository({
      rpc,
      from,
    } as unknown as SupabaseClientLike);

    await expect(repo.getForValidator(VALIDATOR_ID)).resolves.toBe(REFERENCE_CODE);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("withdrawal_reference", {
      p_validator_id: VALIDATOR_ID,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it("returns null when the RPC returns null (no saved answers or absent)", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    const repo = new SupabaseWithdrawalReferenceRepository({
      rpc,
    } as unknown as SupabaseClientLike);

    await expect(repo.getForValidator(VALIDATOR_ID)).resolves.toBeNull();
  });

  it.each([
    undefined,
    "",
    "abc",
    "0".repeat(31),
    "0".repeat(33),
    "F".repeat(32),
    `VAL_${"a".repeat(32)}`,
    {},
    [],
    42,
  ])("rejects unrecognized RPC output %j with RepositoryError", async (data) => {
    const repo = new SupabaseWithdrawalReferenceRepository({
      rpc: async () => ({ data, error: null }),
    } as unknown as SupabaseClientLike);

    await expect(repo.getForValidator(VALIDATOR_ID)).rejects.toMatchObject({
      operation: "validators.withdrawalReference",
    });
  });

  it("maps RPC errors and thrown rejections to RepositoryError without leaking IDs", async () => {
    const rpcErrorRepo = new SupabaseWithdrawalReferenceRepository({
      rpc: async () => ({ data: null, error: { code: "42501", message: "permission denied" } }),
    } as unknown as SupabaseClientLike);
    const rpcRejectRepo = new SupabaseWithdrawalReferenceRepository({
      rpc: async () => {
        throw new Error("network down");
      },
    } as unknown as SupabaseClientLike);

    const err1 = await rpcErrorRepo.getForValidator(VALIDATOR_ID).catch((e) => e);
    expect(err1).toBeInstanceOf(RepositoryError);
    expect(err1.operation).toBe("validators.withdrawalReference");
    expect(err1.message).not.toContain(VALIDATOR_ID);

    const err2 = await rpcRejectRepo.getForValidator(VALIDATOR_ID).catch((e) => e);
    expect(err2).toBeInstanceOf(RepositoryError);
    expect(err2.operation).toBe("validators.withdrawalReference");
    expect(err2.message).not.toContain(VALIDATOR_ID);
  });
});
