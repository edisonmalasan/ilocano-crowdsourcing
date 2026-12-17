import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { verifySameOrigin } from "@/lib/admin/same-origin";
import { computeSessionDigest } from "@/lib/admin/require-access";
import { researcherSignInRefusalMessage } from "@/lib/admin/signin-core";
import {
  WITHDRAWAL_PREVIEW_MAX_ATTEMPTS,
  WITHDRAWAL_PREVIEW_WINDOW_SECONDS,
  buildWithdrawalPreviewThrottleKey,
  runWithdrawalConfirm,
  runWithdrawalPreview,
} from "@/lib/admin/withdrawal-core";
import {
  RepositoryError,
  type SignInAttemptsRepository,
  type WithdrawalsRepository,
} from "@/lib/repositories";
import type { SupabaseClientLike } from "@/lib/repositories/supabase/client";
import {
  CONFIRM_WITHDRAWAL_FUNCTION,
  PREVIEW_WITHDRAWAL_FUNCTION,
  SupabaseWithdrawalsRepository,
} from "@/lib/repositories/supabase/withdrawals";
import {
  normalizeReferenceCode,
  withdrawalConfirmInputSchema,
  withdrawalPreviewInputSchema,
} from "@/schemas/withdrawal";

const SAMPLE_HEX = "0123456789abcdef0123456789abcdef";
const SAMPLE_UPPER = "0123456789ABCDEF0123456789ABCDEF";
const SAMPLE_HYPHENATED = "01234567-89AB-cdef-0123-456789abcdef";
const SAMPLE_SESSION_DIGEST = createHash("sha256")
  .update("signed-cookie-value", "utf8")
  .digest("hex");
const ADMIN_ENV = {
  operatorSecrets: ["valid-operator-secret-01"],
  sessionSecret: "session-secret-with-plenty-of-bytes-123456",
};

function headerReader(map: Record<string, string | null | undefined>) {
  const normalized = new Map<string, string | null | undefined>();
  for (const [k, v] of Object.entries(map)) {
    normalized.set(k.toLowerCase(), v);
  }
  return (name: string) => normalized.get(name.toLowerCase()) ?? null;
}

describe("normalizeReferenceCode and withdrawal schemas", () => {
  it("normalizes 32 hex chars with uppercase and display hyphens to lowercase hex", () => {
    expect(normalizeReferenceCode(SAMPLE_HEX)).toBe(SAMPLE_HEX);
    expect(normalizeReferenceCode(SAMPLE_UPPER)).toBe(SAMPLE_HEX);
    expect(normalizeReferenceCode(SAMPLE_HYPHENATED)).toBe(SAMPLE_HEX);
    expect(normalizeReferenceCode(`  ${SAMPLE_HYPHENATED}  `)).toBe(SAMPLE_HEX);
    expect(
      withdrawalPreviewInputSchema.parse({ referenceCode: SAMPLE_HYPHENATED }).referenceCode,
    ).toBe(SAMPLE_HEX);
  });

  it.each([
    ["empty", ""],
    ["whitespace only", "   "],
    ["31 hex chars", "0123456789abcdef0123456789abcde"],
    ["33 hex chars", "0123456789abcdef0123456789abcdef0"],
    ["non-hex character", "0123456789abcdef0123456789abcdeg"],
    ["internal space", "0123456789abcdef 0123456789abcdef"],
    ["leading hyphen", `-${SAMPLE_HEX}`],
    ["trailing hyphen", `${SAMPLE_HEX}-`],
    ["double hyphen", "01234567--89abcdef0123456789abcdef"],
  ])("rejects invalid reference code: %s", (_label, candidate) => {
    expect(normalizeReferenceCode(candidate)).toBeNull();
    expect(withdrawalPreviewInputSchema.safeParse({ referenceCode: candidate }).success).toBe(
      false,
    );
  });

  it("enforces strictObject on preview and confirm schemas", () => {
    expect(
      withdrawalPreviewInputSchema.safeParse({ referenceCode: SAMPLE_HEX, extra: true }).success,
    ).toBe(false);
    expect(
      withdrawalConfirmInputSchema.safeParse({
        ticket: "ticket-1",
        credential: "secret",
        extra: 1,
      }).success,
    ).toBe(false);
  });
});

describe("verifySameOrigin", () => {
  it("accepts matching origin and host with same-origin fetch metadata", () => {
    expect(
      verifySameOrigin(
        headerReader({
          origin: "https://sadino.example",
          host: "sadino.example",
          "sec-fetch-site": "same-origin",
        }),
      ),
    ).toBe(true);

    expect(
      verifySameOrigin(
        headerReader({
          origin: "http://localhost:3000",
          "x-forwarded-host": "localhost:3000",
          "x-forwarded-proto": "http",
        }),
      ),
    ).toBe(true);
  });

  it.each([
    ["missing origin", { host: "sadino.example" }],
    ["null origin", { origin: "null", host: "sadino.example" }],
    ["cross-origin origin", { origin: "https://evil.example", host: "sadino.example" }],
    [
      "cross-site sec-fetch-site",
      { origin: "https://sadino.example", host: "sadino.example", "sec-fetch-site": "cross-site" },
    ],
    [
      "same-site sec-fetch-site",
      { origin: "https://sadino.example", host: "sadino.example", "sec-fetch-site": "same-site" },
    ],
    [
      "proto mismatch",
      { origin: "http://sadino.example", host: "sadino.example", "x-forwarded-proto": "https" },
    ],
    ["missing host", { origin: "https://sadino.example" }],
    ["origin with path", { origin: "https://sadino.example/path", host: "sadino.example" }],
    [
      "origin with credentials",
      { origin: "https://user:pass@sadino.example", host: "sadino.example" },
    ],
  ])("fails closed on %s", (_label, headers) => {
    expect(verifySameOrigin(headerReader(headers))).toBe(false);
  });
});

describe("computeSessionDigest", () => {
  it("produces 64-character lowercase SHA-256 hex matching the authenticated cookie", () => {
    const cookie = "eyJ2IjoxfQ.signature";
    const digest = computeSessionDigest(cookie);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).toBe(createHash("sha256").update(cookie, "utf8").digest("hex"));
  });
});

describe("SupabaseWithdrawalsRepository", () => {
  function fakeRpcClient(
    handler: (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { code: string; message: string } | null }>,
  ): SupabaseClientLike {
    return {
      from() {
        throw new Error("table builder must not be used");
      },
      rpc(fn, args) {
        return handler(fn, args);
      },
    };
  }

  it("calls preview_withdrawal with p_code and p_session_digest and validates output", async () => {
    const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const repo = new SupabaseWithdrawalsRepository(
      fakeRpcClient(async (fn, args) => {
        calls.push({ fn, args });
        return { data: { ticket: "tk_123", batches: 2, answers: 7 }, error: null };
      }),
    );

    const preview = await repo.preview(SAMPLE_HEX, SAMPLE_SESSION_DIGEST);
    expect(preview).toEqual({ ticket: "tk_123", batches: 2, answers: 7 });
    expect(calls).toEqual([
      {
        fn: PREVIEW_WITHDRAWAL_FUNCTION,
        args: { p_code: SAMPLE_HEX, p_session_digest: SAMPLE_SESSION_DIGEST },
      },
    ]);
  });

  it("returns null when preview_withdrawal returns null", async () => {
    const repo = new SupabaseWithdrawalsRepository(
      fakeRpcClient(async () => ({ data: null, error: null })),
    );
    await expect(repo.preview(SAMPLE_HEX, SAMPLE_SESSION_DIGEST)).resolves.toBeNull();
  });

  it("calls confirm_withdrawal and validates outcome union", async () => {
    const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const repo = new SupabaseWithdrawalsRepository(
      fakeRpcClient(async (fn, args) => {
        calls.push({ fn, args });
        return { data: "removed", error: null };
      }),
    );

    const outcome = await repo.confirm("tk_123", SAMPLE_SESSION_DIGEST);
    expect(outcome).toBe("removed");
    expect(calls).toEqual([
      {
        fn: CONFIRM_WITHDRAWAL_FUNCTION,
        args: { p_ticket: "tk_123", p_session_digest: SAMPLE_SESSION_DIGEST },
      },
    ]);
  });

  it("raises RepositoryError without leaking sensitive values on malformed RPC return or DB error", async () => {
    const badShapeRepo = new SupabaseWithdrawalsRepository(
      fakeRpcClient(async () => ({ data: "unexpected", error: null })),
    );
    await expect(
      badShapeRepo.confirm("tk_secret_999", SAMPLE_SESSION_DIGEST),
    ).rejects.toMatchObject({
      name: "RepositoryError",
      operation: "withdrawals.confirm",
    });

    const failingRepo = new SupabaseWithdrawalsRepository(
      fakeRpcClient(async () => ({
        data: null,
        error: { code: "42501", message: "permission denied" },
      })),
    );
    try {
      await failingRepo.preview(SAMPLE_HEX, SAMPLE_SESSION_DIGEST);
      throw new Error("expected RepositoryError");
    } catch (error) {
      expect(error).toBeInstanceOf(RepositoryError);
      const repoErr = error as RepositoryError;
      expect(repoErr.operation).toBe("withdrawals.preview");
      expect(repoErr.message).not.toContain(SAMPLE_HEX);
      expect(repoErr.message).not.toContain(SAMPLE_SESSION_DIGEST);
    }
  });
});

describe("runWithdrawalPreview and runWithdrawalConfirm", () => {
  function makeDeps(
    options: {
      previewAttemptCount?: number;
      signInAttemptCount?: number;
      failThrottle?: boolean;
      previewResult?: { ticket: string; batches: number; answers: number } | null;
      confirmResult?: "removed" | "stale" | "invalid";
      failConfirm?: boolean;
    } = {},
  ) {
    const calls: string[] = [];
    const logs: string[] = [];

    const attempts: SignInAttemptsRepository = {
      async recordAttempt(originKey, windowSeconds) {
        calls.push(`recordAttempt:${originKey}:${windowSeconds}`);
        if (options.failThrottle) throw new Error("throttle db down");
        if (originKey.startsWith("wp:")) return options.previewAttemptCount ?? 1;
        return options.signInAttemptCount ?? 1;
      },
      async clear(originKey) {
        calls.push(`clear:${originKey}`);
      },
    };

    const withdrawals: WithdrawalsRepository = {
      async preview(code, digest) {
        calls.push(`preview:${code}:${digest}`);
        return options.previewResult === undefined
          ? { ticket: "tk_1", batches: 1, answers: 4 }
          : options.previewResult;
      },
      async confirm(ticket, digest) {
        calls.push(`confirm:${ticket}:${digest}`);
        if (options.failConfirm) throw new Error("confirm db down");
        return options.confirmResult ?? "removed";
      },
    };

    return {
      attempts,
      withdrawals,
      calls,
      logs,
      log: (line: string) => logs.push(line),
    };
  }

  it("throttles lookup before calling preview_withdrawal and never logs secrets or codes", async () => {
    const originKey = "203.0.113.10";
    const deps = makeDeps({ previewAttemptCount: WITHDRAWAL_PREVIEW_MAX_ATTEMPTS + 1 });

    const outcome = await runWithdrawalPreview({
      normalizedCode: SAMPLE_HEX,
      sessionDigest: SAMPLE_SESSION_DIGEST,
      originKey,
      deps,
    });

    expect(outcome.status).toBe("throttled");
    expect(deps.calls).toEqual([
      `recordAttempt:${buildWithdrawalPreviewThrottleKey(originKey)}:${WITHDRAWAL_PREVIEW_WINDOW_SECONDS}`,
    ]);
    expect(deps.logs.join("\n")).not.toContain(SAMPLE_HEX);
    expect(deps.logs.join("\n")).not.toContain(SAMPLE_SESSION_DIGEST);
  });

  it("fails closed when preview throttle fails", async () => {
    const deps = makeDeps({ failThrottle: true });
    const outcome = await runWithdrawalPreview({
      normalizedCode: SAMPLE_HEX,
      sessionDigest: SAMPLE_SESSION_DIGEST,
      originKey: "203.0.113.10",
      deps,
    });

    expect(outcome.status).toBe("unavailable");
    expect(deps.calls.some((call) => call.startsWith("preview:"))).toBe(false);
  });

  it("refuses confirm without calling confirm_withdrawal when reauthentication fails or throttles", async () => {
    const wrongCredDeps = makeDeps();
    const wrongOutcome = await runWithdrawalConfirm({
      input: { ticket: "tk_1", credential: "wrong-credential" },
      sessionDigest: SAMPLE_SESSION_DIGEST,
      adminEnv: ADMIN_ENV,
      originKey: "203.0.113.10",
      deps: { ...wrongCredDeps, nowMs: 1_700_000_000_000 },
    });
    expect(wrongOutcome).toEqual({
      status: "reauth_failed",
      message: researcherSignInRefusalMessage(),
    });
    expect(wrongCredDeps.calls.some((call) => call.startsWith("confirm:"))).toBe(false);

    const throttledDeps = makeDeps({ signInAttemptCount: 11 });
    const throttledOutcome = await runWithdrawalConfirm({
      input: { ticket: "tk_1", credential: ADMIN_ENV.operatorSecrets[0]! },
      sessionDigest: SAMPLE_SESSION_DIGEST,
      adminEnv: ADMIN_ENV,
      originKey: "203.0.113.10",
      deps: { ...throttledDeps, nowMs: 1_700_000_000_000 },
    });
    expect(throttledOutcome).toEqual({
      status: "reauth_failed",
      message: researcherSignInRefusalMessage(),
    });
    expect(throttledDeps.calls.some((call) => call.startsWith("confirm:"))).toBe(false);
  });

  it.each(["removed", "stale", "invalid"] as const)(
    "executes confirm_withdrawal after valid reauthentication and returns %s",
    async (confirmResult) => {
      const deps = makeDeps({ confirmResult });
      const outcome = await runWithdrawalConfirm({
        input: { ticket: "tk_secret_ticket", credential: ADMIN_ENV.operatorSecrets[0]! },
        sessionDigest: SAMPLE_SESSION_DIGEST,
        adminEnv: ADMIN_ENV,
        originKey: "203.0.113.10",
        deps: { ...deps, nowMs: 1_700_000_000_000 },
      });

      expect(outcome.status).toBe(confirmResult);
      expect(deps.calls).toContain(`confirm:tk_secret_ticket:${SAMPLE_SESSION_DIGEST}`);
      expect(deps.calls).toContain("clear:203.0.113.10");
      expect(deps.logs.join("\n")).not.toContain("tk_secret_ticket");
      expect(deps.logs.join("\n")).not.toContain(ADMIN_ENV.operatorSecrets[0]!);
      expect(deps.logs.join("\n")).not.toContain(SAMPLE_SESSION_DIGEST);
    },
  );
});
