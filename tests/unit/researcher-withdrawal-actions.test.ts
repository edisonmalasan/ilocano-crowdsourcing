import { createHash } from "node:crypto";

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  headersMap: new Map<string, string>(),
  sessionCookie: undefined as string | undefined,
  cookieWrites: [] as Array<{ name: string; value: string }>,
  adminEnv: null as { operatorSecrets: readonly string[]; sessionSecret: string } | null,
  nowMs: 1_700_000_000_000,
  clientConstructions: 0,
  attemptCounts: new Map<string, number>(),
  previewCalls: [] as Array<{ code: string; digest: string }>,
  confirmCalls: [] as Array<{ ticket: string; digest: string }>,
  previewResponse: { ticket: "tk_server_1", batches: 2, answers: 5 } as {
    ticket: string;
    batches: number;
    answers: number;
  } | null,
  confirmResponse: "removed" as "removed" | "stale" | "invalid",
  forbiddenCalled: false,
}));

vi.mock("next/headers", () => ({
  headers: async () => h.headersMap,
  cookies: async () => ({
    get: () => (h.sessionCookie === undefined ? undefined : { value: h.sessionCookie }),
    set: (name: string, value: string) => {
      h.cookieWrites.push({ name, value });
    },
  }),
}));

vi.mock("next/navigation", () => ({
  forbidden: () => {
    h.forbiddenCalled = true;
    throw new Error("forbidden() was called");
  },
}));

vi.mock("@/lib/admin/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin/env")>();
  return { ...actual, getAdminEnv: () => h.adminEnv };
});

vi.mock("@/lib/admin/clock", () => ({
  serverNowMs: () => h.nowMs,
}));

vi.mock("@/lib/env/server", () => ({
  getServerEnv: () => ({}),
  ServerEnvError: class extends Error {},
}));

vi.mock("@/lib/repositories/supabase", () => ({
  createSignInAttemptsRepository: () => {
    h.clientConstructions += 1;
    return {
      recordAttempt: async (key: string) => {
        const next = (h.attemptCounts.get(key) ?? 0) + 1;
        h.attemptCounts.set(key, next);
        return next;
      },
      clear: async (key: string) => {
        h.attemptCounts.delete(key);
      },
    };
  },
  createWithdrawalsRepository: () => {
    h.clientConstructions += 1;
    return {
      preview: async (code: string, digest: string) => {
        h.previewCalls.push({ code, digest });
        return h.previewResponse;
      },
      confirm: async (ticket: string, digest: string) => {
        h.confirmCalls.push({ ticket, digest });
        return h.confirmResponse;
      },
    };
  },
  createSupabaseRepositories: () => ({
    operationalEvents: {
      recordEvent: async () => {},
      countForWindow: async () => 0,
      hasDispatch: async () => false,
      recordDispatch: async () => {},
      pruneBefore: async () => 0,
    },
  }),
}));

import { issueResearcherSession } from "@/lib/admin/session";
import { RESEARCHER_REFUSAL_MESSAGE } from "@/lib/admin/guard";
import { confirmWithdrawalAction, previewWithdrawalAction } from "@/lib/admin/withdrawal-actions";
import ResearcherWithdrawalsPage from "@/app/researcher/(protected)/withdrawals/page";

const OPERATOR_SECRET = "withdraw-operator-key-01";
const SESSION_SECRET = "withdraw-session-secret-0123456789";

function validSessionCookie(): string {
  return issueResearcherSession({
    ordinal: 1,
    credential: OPERATOR_SECRET,
    nowMs: h.nowMs,
    secret: SESSION_SECRET,
  });
}

beforeEach(() => {
  h.headersMap = new Map([
    ["origin", "https://sadino.example"],
    ["host", "sadino.example"],
    ["sec-fetch-site", "same-origin"],
    ["x-forwarded-for", "203.0.113.55"],
  ]);
  h.adminEnv = { operatorSecrets: [OPERATOR_SECRET], sessionSecret: SESSION_SECRET };
  h.sessionCookie = validSessionCookie();
  h.cookieWrites = [];
  h.clientConstructions = 0;
  h.attemptCounts.clear();
  h.previewCalls = [];
  h.confirmCalls = [];
  h.previewResponse = { ticket: "tk_server_1", batches: 2, answers: 5 };
  h.confirmResponse = "removed";
  h.forbiddenCalled = false;
});

describe("researcher withdrawal Server Actions", () => {
  it("fails closed on missing or cross-origin headers before reading session or DB", async () => {
    h.headersMap = new Map([["host", "sadino.example"]]);
    expect(
      await previewWithdrawalAction({ referenceCode: "0123456789abcdef0123456789abcdef" }),
    ).toMatchObject({
      status: "forbidden",
    });
    expect(
      await confirmWithdrawalAction({ ticket: "tk_server_1", credential: OPERATOR_SECRET }),
    ).toMatchObject({ status: "forbidden" });
    expect(h.clientConstructions).toBe(0);

    h.headersMap = new Map([
      ["origin", "https://evil.example"],
      ["host", "sadino.example"],
      ["sec-fetch-site", "cross-site"],
    ]);
    expect(
      await previewWithdrawalAction({ referenceCode: "0123456789abcdef0123456789abcdef" }),
    ).toMatchObject({
      status: "forbidden",
    });
    expect(h.clientConstructions).toBe(0);
  });

  it("refuses unauthenticated requests before constructing any DB client", async () => {
    h.sessionCookie = undefined;
    expect(
      await previewWithdrawalAction({ referenceCode: "0123456789abcdef0123456789abcdef" }),
    ).toEqual({
      status: "unauthorized",
      message: RESEARCHER_REFUSAL_MESSAGE,
    });
    expect(
      await confirmWithdrawalAction({ ticket: "tk_server_1", credential: OPERATOR_SECRET }),
    ).toEqual({
      status: "unauthorized",
      message: RESEARCHER_REFUSAL_MESSAGE,
    });
    expect(h.clientConstructions).toBe(0);
  });

  it("rejects malformed input before constructing any DB client", async () => {
    expect(await previewWithdrawalAction({ referenceCode: "not-hex" })).toMatchObject({
      status: "invalid_code",
    });
    expect(
      await confirmWithdrawalAction({ ticket: "", credential: OPERATOR_SECRET }),
    ).toMatchObject({
      status: "invalid",
    });
    expect(h.clientConstructions).toBe(0);
  });

  it("normalizes uppercase/hyphenated code and passes SHA-256 cookie digest to preview_withdrawal", async () => {
    const expectedDigest = createHash("sha256").update(h.sessionCookie!, "utf8").digest("hex");

    const result = await previewWithdrawalAction({
      referenceCode: "01234567-89AB-cdef-0123-456789ABCDEF",
    });

    expect(result).toEqual({
      status: "preview",
      preview: { ticket: "tk_server_1", batches: 2, answers: 5 },
    });
    expect(h.previewCalls).toEqual([
      { code: "0123456789abcdef0123456789abcdef", digest: expectedDigest },
    ]);
  });

  it("rejects another researcher's valid key during confirmation", async () => {
    const other = "second-operator-test-key";
    h.adminEnv = { operatorSecrets: [OPERATOR_SECRET, other], sessionSecret: SESSION_SECRET };
    const result = await confirmWithdrawalAction({ ticket: "tk_server_1", credential: other });
    expect(result.status).toBe("reauth_failed");
    expect(h.confirmCalls).toEqual([]);
  });

  it("reauthenticates without rotating session cookie and passes cookie digest to confirm_withdrawal", async () => {
    const expectedDigest = createHash("sha256").update(h.sessionCookie!, "utf8").digest("hex");

    const bad = await confirmWithdrawalAction({
      ticket: "tk_server_1",
      credential: "wrong-key",
    });
    expect(bad.status).toBe("reauth_failed");
    expect(h.confirmCalls).toEqual([]);

    const good = await confirmWithdrawalAction({
      ticket: "tk_server_1",
      credential: OPERATOR_SECRET,
    });
    expect(good.status).toBe("removed");
    expect(h.confirmCalls).toEqual([{ ticket: "tk_server_1", digest: expectedDigest }]);
    expect(h.cookieWrites).toEqual([]);
  });
});

describe("ResearcherWithdrawalsPage", () => {
  it("enforces requireResearcherAccess before rendering", async () => {
    h.sessionCookie = undefined;
    await expect(ResearcherWithdrawalsPage()).rejects.toThrow("forbidden() was called");
    expect(h.forbiddenCalled).toBe(true);
  });

  it("renders the protected withdrawal page with one h1, main landmark, and lookup form", async () => {
    const html = renderToStaticMarkup(await ResearcherWithdrawalsPage());
    expect(html).toContain('<main id="main"');
    expect([...html.matchAll(/<h1[^>]*>/g)]).toHaveLength(1);
    expect(html).toContain("Withdrawal requests");
    expect(html).not.toContain("Sign out");
    expect(html).toContain("Look up reference code");
    expect(html).toContain("Removal affects the study database and future exports.");
  });
});
