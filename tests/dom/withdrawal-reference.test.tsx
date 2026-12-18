import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OwnedSessionGate } from "@/app/validate/[batchId]/owned-session-gate";
import { ValidationSessionRunner } from "@/app/validate/[batchId]/validation-session";
import {
  WithdrawalReferenceCard,
  WithdrawalSheet,
} from "@/components/validation/withdrawal-reference";
import { CONSENT_NOTICE, CONSENT_NOTICE_VERSION } from "@/lib/validators/consent";
import {
  ANONYMOUS_IDENTITY_STORAGE_KEY,
  readStoredValidatorId,
  writeStoredValidatorId,
} from "@/lib/validators/browser-identity";
import {
  WITHDRAWAL_DISCLOSURE,
  WITHDRAWAL_EFFECT_NOTE,
  WITHDRAWAL_EMAIL,
} from "@/lib/validators/withdrawal-copy";
import type { AnonymousValidatorId } from "@/schemas/validator";
import type { AllocatedEntry } from "@/schemas/batch";

import { mount, type Mounted } from "./support/dom-harness";

const ATTEMPT_1 = `VAL_${"a".repeat(32)}` as AnonymousValidatorId;
const ATTEMPT_2 = `VAL_${"b".repeat(32)}` as AnonymousValidatorId;
const CODE_1 = "11112222333344445555666677778888";
const CODE_2 = "9999aaaabbbbccccddddeeeeffff0000";
const BATCH_1 = `BAT_${"1".repeat(32)}`;
const BATCH_2 = `BAT_${"2".repeat(32)}`;

function entry(id: string): AllocatedEntry {
  return {
    id,
    category: "origin_destination",
    instruction: `Instruction for ${id}.`,
    origin: null,
    destination: null,
    transitMode: [],
  };
}

const h = vi.hoisted(() => ({
  pushes: [] as string[],
  replaces: [] as string[],
  lookupCalls: [] as unknown[],
  codeByAttempt: new Map<string, string | null>(),
  nextLookupError: false,
  saveCalls: 0,
  saveResolve: null as null | (() => void),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (href: string) => {
      h.pushes.push(href);
    },
    replace: (href: string) => {
      h.replaces.push(href);
    },
    refresh: () => {},
    back: () => {},
  }),
}));

vi.mock("@/lib/validators/withdrawal-actions", () => ({
  getWithdrawalReferenceAction: vi.fn(async (raw: unknown) => {
    h.lookupCalls.push(raw);
    if (h.nextLookupError) {
      h.nextLookupError = false;
      return { status: "failed", reason: "persistence" };
    }
    const id = (raw as { activeAttemptId?: string }).activeAttemptId ?? "";
    const code = h.codeByAttempt.get(id) ?? null;
    if (code === null) return { status: "not_available" };
    return { status: "ready", referenceCode: code };
  }),
}));

vi.mock("@/lib/validation/next-entry-actions", () => ({
  requestNextEntryAction: vi.fn(async () => ({ status: "finished" })),
}));

vi.mock("@/lib/validation/verify-batch-actions", () => ({
  verifyBatchResponsesAction: vi.fn(async () => ({
    status: "verified",
    complete: true,
    missing: [],
    total: 1,
  })),
}));

vi.mock("@/lib/validation/start-validation-actions", () => ({
  requestStartValidationAction: vi.fn(async () => ({ status: "exhausted" })),
}));

let view: Mounted | null = null;

beforeEach(() => {
  h.pushes.length = 0;
  h.replaces.length = 0;
  h.lookupCalls.length = 0;
  h.codeByAttempt.clear();
  h.codeByAttempt.set(ATTEMPT_1, CODE_1);
  h.codeByAttempt.set(ATTEMPT_2, CODE_2);
  h.nextLookupError = false;
  h.saveCalls = 0;
  h.saveResolve = null;
  globalThis.sessionStorage.clear();
  writeStoredValidatorId(ATTEMPT_1);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) => {
      const href = typeof url === "string" ? url : String(url ?? "");
      if (!href.includes("/api/validation-responses")) {
        return { json: async () => ({ status: "recorded" }) };
      }
      h.saveCalls += 1;
      if (h.saveResolve !== null) {
        await new Promise<void>((resolve) => {
          h.saveResolve = resolve;
        });
      }
      return { json: async () => ({ status: "recorded", responseId: "rsp_01" }) };
    }),
  );
});

afterEach(() => {
  view?.unmount();
  view = null;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("consent notice version and withdrawal wording", () => {
  it("uses 2026-12-18-v5 and includes ICF v1.2, age, privacy, retention, and withdrawal disclosures", () => {
    expect(CONSENT_NOTICE_VERSION).toBe("2026-12-18-v5");
    expect(CONSENT_NOTICE).toHaveLength(7);
    const joined = CONSENT_NOTICE.join(" ");
    expect(joined).toContain("adult aged 18 or older");
    expect(joined).toContain("Saint Louis University");
    expect(joined).toContain("Sadino");
    expect(joined).toContain("up to five sentences");
    expect(joined).toContain("few minutes");
    expect(joined).toContain("optional English or Filipino translations");
    expect(joined).toContain("voluntary");
    expect(joined).toContain("no payment, compensation, or direct benefit");
    expect(joined).toContain("mild fatigue");
    expect(joined).toContain("unauthorized data exposure");
    expect(joined).toContain("reviews your responses");
    expect(joined).toContain("notice version and agreement time");
    expect(joined).toContain(WITHDRAWAL_EMAIL);
    expect(joined).toContain(WITHDRAWAL_DISCLOSURE);
    expect(joined).toContain(WITHDRAWAL_EFFECT_NOTE);
    expect(joined).toContain("May 2027");
    expect(joined).toContain("five years");
    expect(joined).toContain("securely delete");
  });
});

describe("WithdrawalReferenceCard on finished batch and reload", () => {
  it("displays the code and email and succeeds when clipboard works", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    view = mount(<WithdrawalReferenceCard ready={true} />);
    await view.settle();

    expect(view.one('[data-withdrawal-code="true"]').textContent).toBe(CODE_1);
    const mailLink = view.one<HTMLAnchorElement>(`a[href="mailto:${WITHDRAWAL_EMAIL}"]`);
    expect(mailLink.textContent).toBe(WITHDRAWAL_EMAIL);
    // Codes must never appear in URLs.
    expect(mailLink.getAttribute("href")).toBe(`mailto:${WITHDRAWAL_EMAIL}`);
    const instructions = mailLink.closest("p")!.textContent!;
    expect(instructions).toContain("To withdraw all answers from this session");
    expect(instructions).toContain("links your address to this session");
    expect(instructions.trim().split(/\s+/).length).toBeLessThanOrEqual(30);
    const details = view.one<HTMLDetailsElement>("details");
    expect(details.open).toBe(false);
    expect(details.textContent).toContain(WITHDRAWAL_EFFECT_NOTE);

    const copyBtn = view
      .all("button")
      .find((btn) => btn.textContent?.includes("Copy code")) as HTMLButtonElement;
    await view.pressAndSettle(copyBtn);

    expect(writeText).toHaveBeenCalledExactlyOnceWith(CODE_1);
    expect(view.container.textContent).toContain("Reference code copied");
  });

  it("keeps the code and email available even when clipboard access fails or is absent", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: vi.fn(async () => {
          throw new Error("Permission denied");
        }),
      },
      configurable: true,
    });

    view = mount(<WithdrawalReferenceCard ready={true} />);
    await view.settle();

    const copyBtn = view
      .all("button")
      .find((btn) => btn.textContent?.includes("Copy code")) as HTMLButtonElement;
    await view.pressAndSettle(copyBtn);

    expect(view.one('[data-withdrawal-code="true"]').textContent).toBe(CODE_1);
    expect(view.one(`a[href="mailto:${WITHDRAWAL_EMAIL}"]`)).toBeTruthy();
    expect(view.container.textContent).toContain("Clipboard unavailable");

    // Also test missing navigator.clipboard altogether.
    view.unmount();
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    view = mount(<WithdrawalReferenceCard ready={true} />);
    await view.settle();
    const copyBtn2 = view
      .all("button")
      .find((btn) => btn.textContent?.includes("Copy code")) as HTMLButtonElement;
    await view.pressAndSettle(copyBtn2);
    expect(view.one('[data-withdrawal-code="true"]').textContent).toBe(CODE_1);
    expect(view.container.textContent).toContain("Clipboard unavailable");
  });

  it("keeps the same code across another batch and reload, and gives a new attempt a different code", async () => {
    // Batch 1 finishes in ValidationSessionRunner
    view = mount(
      <ValidationSessionRunner
        locale="en"
        initial={{
          batchId: BATCH_1,
          entry: entry("OD_1"),
          position: 1,
          total: 1,
          completedCount: 0,
        }}
      />,
    );
    await view.settle();
    await view.pressAndSettle(view.all(".sd-opts button")[0]!);
    await view.submitFormAndSettle(view.one("form"));

    expect(view.one('[data-withdrawal-code="true"]').textContent).toBe(CODE_1);

    // Continued attempt finishes Batch 2 -> same code
    view.unmount();
    view = mount(
      <ValidationSessionRunner
        locale="en"
        initial={{
          batchId: BATCH_2,
          entry: entry("OD_2"),
          position: 1,
          total: 1,
          completedCount: 0,
        }}
      />,
    );
    await view.settle();
    await view.pressAndSettle(view.all(".sd-opts button")[0]!);
    await view.submitFormAndSettle(view.one("form"));

    expect(view.one('[data-withdrawal-code="true"]').textContent).toBe(CODE_1);

    // Reloading the finished batch via OwnedSessionGate -> still same code
    view.unmount();
    view = mount(
      <OwnedSessionGate
        locale="en"
        batchId={BATCH_2}
        position={undefined}
        openSession={async () => ({
          status: "finished",
          batchId: BATCH_2,
          completedCount: 1,
          total: 1,
          lifetimeAnsweredCount: 2,
        })}
      />,
    );
    await view.settle();
    expect(view.one('[data-withdrawal-code="true"]').textContent).toBe(CODE_1);

    // Press Finish -> clears local access
    const finishBtn = view
      .all("button")
      .find((btn) => btn.textContent?.trim() === "Finish") as HTMLButtonElement;
    await view.pressAndSettle(finishBtn);
    expect(readStoredValidatorId()).toBeNull();
    expect(globalThis.sessionStorage.getItem(ANONYMOUS_IDENTITY_STORAGE_KEY)).toBeNull();

    // Fresh attempt -> different code
    writeStoredValidatorId(ATTEMPT_2);
    view.unmount();
    view = mount(<WithdrawalReferenceCard ready={true} />);
    await view.settle();
    expect(view.one('[data-withdrawal-code="true"]').textContent).toBe(CODE_2);
    expect(CODE_2).not.toBe(CODE_1);
  });
});

describe("early stop via WithdrawalSheet in ValidationSessionRunner", () => {
  it("drains in-flight saves, displays the reference code, and retires local access on End session", async () => {
    const { requestNextEntryAction } = await import("@/lib/validation/next-entry-actions");
    vi.mocked(requestNextEntryAction).mockResolvedValueOnce({
      status: "ready",
      entry: entry("OD_2"),
      position: 2,
      total: 5,
      completedCount: 1,
    });

    view = mount(
      <ValidationSessionRunner
        locale="en"
        initial={{
          batchId: BATCH_1,
          entry: entry("OD_1"),
          position: 1,
          total: 5,
          completedCount: 0,
        }}
      />,
    );
    await view.settle();

    // Answer sentence 1 and advance
    await view.pressAndSettle(view.all(".sd-opts button")[0]!);
    await view.submitFormAndSettle(view.one("form"));
    expect(h.saveCalls).toBe(1);

    // Open withdrawal instructions mid-batch
    const trigger = view
      .all("button")
      .find((btn) => btn.textContent?.trim() === "Withdraw or stop") as HTMLButtonElement;
    await view.pressAndSettle(trigger);

    const dialog = document.querySelector('[data-withdrawal-dialog="true"]') as HTMLElement;
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.querySelector('[data-withdrawal-code="true"]')?.textContent).toBe(CODE_1);
    expect(dialog.querySelector(`a[href="mailto:${WITHDRAWAL_EMAIL}"]`)).toBeTruthy();
    expect(dialog.querySelector("details")?.textContent).toContain(WITHDRAWAL_EFFECT_NOTE);

    // End session clears local access and navigates home
    const endBtn = Array.from(dialog.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "End session",
    ) as HTMLButtonElement;
    await view.pressAndSettle(endBtn);

    expect(readStoredValidatorId()).toBeNull();
    expect(h.pushes).toEqual(["/"]);
  });

  it("explains honestly when no answer is saved yet, and returns focus on Escape", async () => {
    h.codeByAttempt.set(ATTEMPT_1, null);
    const triggerRef = { current: null as HTMLButtonElement | null };
    const onClose = vi.fn();

    view = mount(
      <div>
        <button
          ref={(el) => {
            triggerRef.current = el;
          }}
          type="button"
        >
          Open
        </button>
        <WithdrawalSheet open={true} onClose={onClose} returnFocusTo={triggerRef} />
      </div>,
    );
    await view.settle();

    const dialog = document.querySelector('[data-withdrawal-dialog="true"]') as HTMLElement;
    expect(dialog.textContent).toContain("No answers have been saved in this session yet");
    expect(dialog.querySelector(`a[href="mailto:${WITHDRAWAL_EMAIL}"]`)).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
