import { beforeEach, describe, expect, it, vi } from "vitest";

const { getServerEnv, createWithdrawalReferenceRepository, FakeServerEnvError } = vi.hoisted(() => {
  class FakeServerEnvError extends Error {
    override name = "ServerEnvError";
  }
  return {
    getServerEnv: vi.fn(),
    createWithdrawalReferenceRepository: vi.fn(),
    FakeServerEnvError,
  };
});

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/env/server", () => ({
  getServerEnv: () => getServerEnv(),
  ServerEnvError: FakeServerEnvError,
}));
vi.mock("@/lib/repositories/supabase", () => ({
  createWithdrawalReferenceRepository: () => createWithdrawalReferenceRepository(),
}));
vi.mock("@/lib/security/public-throttle", () => ({
  sharedPublicThrottle: { check: vi.fn(async () => true) },
}));

import { RepositoryError, type WithdrawalReferenceRepository } from "@/lib/repositories";
import { digestPublicSecurityComponent } from "@/lib/abuse/public-security-diagnostic";
import { getWithdrawalReferenceAction } from "@/lib/validators/withdrawal-actions";
import {
  runGetWithdrawalReference,
  type WithdrawalReferenceActionDependencies,
} from "@/lib/validators/withdrawal-actions-core";

const VALID_ATTEMPT = "VAL_0123456789abcdef0123456789abcdef";
const RETIRED_ATTEMPT = "VAL_deadbeef";
const REFERENCE_CODE = "fedcba9876543210fedcba9876543210";

class FakeConfigError extends Error {}

function createHarness(outcome: string | null | Error = REFERENCE_CODE) {
  const calls: string[] = [];
  const withdrawalReference: WithdrawalReferenceRepository = {
    getForValidator: vi.fn(async (validatorId) => {
      calls.push(validatorId);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }),
  };
  const deps: WithdrawalReferenceActionDependencies = {
    withdrawalReference,
    ConfigurationFailure: FakeConfigError as never,
  };
  return { deps, calls, withdrawalReference };
}

beforeEach(() => {
  getServerEnv.mockReset();
  createWithdrawalReferenceRepository.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("runGetWithdrawalReference", () => {
  it("returns the 32-hex reference code for a valid 128-bit active attempt", async () => {
    const harness = createHarness(REFERENCE_CODE);
    const result = await runGetWithdrawalReference(
      { activeAttemptId: VALID_ATTEMPT },
      harness.deps,
    );
    expect(result).toEqual({ status: "ready", referenceCode: REFERENCE_CODE });
    expect(harness.calls).toEqual([VALID_ATTEMPT]);
  });

  it("returns not_available when the RPC returns null (before first saved answer or unknown)", async () => {
    const harness = createHarness(null);
    const result = await runGetWithdrawalReference(
      { activeAttemptId: VALID_ATTEMPT },
      harness.deps,
    );
    expect(result).toEqual({ status: "not_available" });
    expect(harness.calls).toEqual([VALID_ATTEMPT]);
  });

  it("refuses retired 8-hex attempt IDs without calling storage or throttle", async () => {
    const harness = createHarness(REFERENCE_CODE);
    const check = vi.fn(() => true);
    const result = await runGetWithdrawalReference(
      { activeAttemptId: RETIRED_ATTEMPT },
      harness.deps,
      { throttle: { check }, originKey: "origin" },
    );
    expect(result).toEqual({ status: "not_available" });
    expect(harness.calls).toEqual([]);
    expect(check).not.toHaveBeenCalled();
  });

  it.each([
    {},
    null,
    { activeAttemptId: "" },
    { activeAttemptId: "not-a-validator" },
    { activeAttemptId: VALID_ATTEMPT.toUpperCase() },
    { activeAttemptId: VALID_ATTEMPT, extra: "unexpected" },
  ])("rejects invalid payload %j before querying storage", async (payload) => {
    const harness = createHarness(REFERENCE_CODE);
    const result = await runGetWithdrawalReference(payload, harness.deps);
    expect(result).toEqual({ status: "failed", reason: "invalid" });
    expect(harness.calls).toEqual([]);
  });

  it("throttles requests and logs privacy-safe digests without leaking code or attempt ID", async () => {
    const harness = createHarness(REFERENCE_CODE);
    const lines: string[] = [];
    const result = await runGetWithdrawalReference(
      { activeAttemptId: VALID_ATTEMPT },
      harness.deps,
      {
        throttle: { check: () => false },
        originKey: "203.0.113.5",
        log: (line) => lines.push(line),
      },
    );
    expect(result).toEqual({ status: "failed", reason: "throttled" });
    expect(harness.calls).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(digestPublicSecurityComponent("203.0.113.5"));
    expect(lines[0]).toContain(digestPublicSecurityComponent(VALID_ATTEMPT));
    expect(lines[0]).not.toContain("203.0.113.5");
    expect(lines[0]).not.toContain(VALID_ATTEMPT);
    expect(lines[0]).not.toContain(REFERENCE_CODE);
  });

  it("maps RepositoryError and ConfigurationFailure without leaking details", async () => {
    const persistenceHarness = createHarness(
      new RepositoryError("validators.withdrawalReference", "db down", {
        detail: "internal detail",
      }),
    );
    const persistenceResult = await runGetWithdrawalReference(
      { activeAttemptId: VALID_ATTEMPT },
      persistenceHarness.deps,
    );
    expect(persistenceResult).toEqual({ status: "failed", reason: "persistence" });
    expect(JSON.stringify(persistenceResult)).not.toContain("internal detail");

    const configHarness = createHarness(new FakeConfigError("missing"));
    const configResult = await runGetWithdrawalReference(
      { activeAttemptId: VALID_ATTEMPT },
      configHarness.deps,
    );
    expect(configResult).toEqual({ status: "failed", reason: "not_configured" });
  });
});

describe("getWithdrawalReferenceAction wrapper", () => {
  it("keeps unexpected database errors out of logs", async () => {
    getServerEnv.mockReturnValue({});
    createWithdrawalReferenceRepository.mockReturnValue({
      getForValidator: vi.fn().mockRejectedValue(new Error(VALID_ATTEMPT + REFERENCE_CODE)),
    });
    expect(await getWithdrawalReferenceAction({ activeAttemptId: VALID_ATTEMPT })).toEqual({
      status: "failed",
      reason: "persistence",
    });
    const logged = vi.mocked(console.error).mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain(VALID_ATTEMPT);
    expect(logged).not.toContain(REFERENCE_CODE);
  });

  it("reports not_configured when database env is missing without building repositories", async () => {
    getServerEnv.mockImplementation(() => {
      throw new FakeServerEnvError("SUPABASE_URL is not set");
    });

    const result = await getWithdrawalReferenceAction({ activeAttemptId: VALID_ATTEMPT });
    expect(result).toEqual({ status: "failed", reason: "not_configured" });
    expect(createWithdrawalReferenceRepository).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("SUPABASE_URL");
  });

  it("refuses retired 8-hex attempt IDs before constructing repositories", async () => {
    getServerEnv.mockReturnValue({});
    const result = await getWithdrawalReferenceAction({ activeAttemptId: RETIRED_ATTEMPT });
    expect(result).toEqual({ status: "not_available" });
    expect(createWithdrawalReferenceRepository).not.toHaveBeenCalled();
  });

  it("forwards a valid minted attempt to the repository and returns its code", async () => {
    getServerEnv.mockReturnValue({});
    const getForValidator = vi.fn(async () => REFERENCE_CODE);
    createWithdrawalReferenceRepository.mockReturnValue({ getForValidator });

    const result = await getWithdrawalReferenceAction({ activeAttemptId: VALID_ATTEMPT });
    expect(result).toEqual({ status: "ready", referenceCode: REFERENCE_CODE });
    expect(getForValidator).toHaveBeenCalledExactlyOnceWith(VALID_ATTEMPT);
  });
});
