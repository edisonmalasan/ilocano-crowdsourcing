import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mount, type Mounted } from "./support/dom-harness";

const h = vi.hoisted(() => ({
  previewCalls: [] as Array<{ referenceCode: string }>,
  confirmCalls: [] as Array<{ ticket: string; credential: string }>,
  previewBehaviour: { kind: "preview" } as
    { kind: "preview" } | { kind: "not_found" } | { kind: "throttled" } | { kind: "hang" },
  confirmBehaviour: { kind: "removed" } as
    | { kind: "removed" }
    | { kind: "reauth_failed" }
    | { kind: "stale" }
    | { kind: "invalid" }
    | { kind: "hang" },
  suspended: [] as Array<() => void>,
}));

function hang(): Promise<void> {
  return new Promise<void>((resolve) => {
    h.suspended.push(resolve);
  });
}

function releaseSuspended(): void {
  while (h.suspended.length > 0) h.suspended.pop()?.();
}

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/admin/withdrawal-actions", () => ({
  previewWithdrawalAction: async (raw: { referenceCode: string }) => {
    h.previewCalls.push(raw);
    if (h.previewBehaviour.kind === "hang") await hang();
    if (h.previewBehaviour.kind === "not_found") {
      return { status: "not_found", message: "No active attempt matched that reference code." };
    }
    if (h.previewBehaviour.kind === "throttled") {
      return {
        status: "throttled",
        message: "Too many code lookups in a short time. Wait a few minutes before trying again.",
      };
    }
    return {
      status: "preview",
      preview: { ticket: "tk_dom_1", batches: 3, answers: 11 },
    };
  },
  confirmWithdrawalAction: async (raw: { ticket: string; credential: string }) => {
    h.confirmCalls.push(raw);
    if (h.confirmBehaviour.kind === "hang") await hang();
    if (h.confirmBehaviour.kind === "reauth_failed") {
      return {
        status: "reauth_failed",
        message: "That credential was not accepted. Check it and try again.",
      };
    }
    if (h.confirmBehaviour.kind === "stale") {
      return {
        status: "stale",
        message:
          "The affected counts changed since this preview was created. Look up the code again to review updated counts before confirming.",
      };
    }
    if (h.confirmBehaviour.kind === "invalid") {
      return {
        status: "invalid",
        message:
          "This confirmation ticket is expired, already used, or no longer valid for your session. Look up the code again.",
      };
    }
    return {
      status: "removed",
      message:
        "The attempt and its responses have been permanently removed from the active study database.",
    };
  },
}));

let mounted: Mounted | undefined;

async function mountWorkflow(): Promise<Mounted> {
  const { WithdrawalWorkflow } =
    await import("@/app/researcher/(protected)/withdrawals/withdrawal-workflow");
  return mount(<WithdrawalWorkflow />);
}

function setInput(mountedHarness: Mounted, selector: string, value: string): void {
  const input = mountedHarness.one<HTMLInputElement>(selector);
  input.value = value;
}

beforeEach(() => {
  h.previewCalls = [];
  h.confirmCalls = [];
  h.previewBehaviour = { kind: "preview" };
  h.confirmBehaviour = { kind: "removed" };
});

afterEach(async () => {
  releaseSuspended();
  await mounted?.settle();
  mounted?.unmount();
  mounted = undefined;
});

describe("WithdrawalWorkflow DOM behavior", () => {
  it("validates malformed codes client-side without calling previewWithdrawalAction", async () => {
    mounted = await mountWorkflow();
    setInput(mounted, 'input[name="referenceCode"]', "too-short");
    await mounted.submitFormAndSettle(mounted.one<HTMLFormElement>("form"));

    expect(h.previewCalls).toEqual([]);
    const input = mounted.one<HTMLInputElement>('input[name="referenceCode"]');
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const describedByIds = (input.getAttribute("aria-describedby") ?? "").split(/\s+/);
    expect(describedByIds).toContain("field-referenceCode-error");
    const errorEl = mounted.one<HTMLElement>("#field-referenceCode-error");
    expect(errorEl.textContent).toContain("32-character hexadecimal");
  });

  it("enforces single-flight latch on lookup submission", async () => {
    h.previewBehaviour = { kind: "hang" };
    mounted = await mountWorkflow();
    setInput(mounted, 'input[name="referenceCode"]', "01234567-89AB-cdef-0123-456789abcdef");

    const form = mounted.one<HTMLFormElement>("form");
    mounted.dispatch(form, new Event("submit", { bubbles: true, cancelable: true }));
    mounted.dispatch(form, new Event("submit", { bubbles: true, cancelable: true }));

    expect(h.previewCalls).toHaveLength(1);
    expect(mounted.one<HTMLButtonElement>('button[type="submit"]').disabled).toBe(true);

    releaseSuspended();
    await mounted.settle();
  });

  it("renders affected counts, supports Cancel without deletion, and restores focus to input", async () => {
    mounted = await mountWorkflow();
    setInput(mounted, 'input[name="referenceCode"]', "01234567-89AB-cdef-0123-456789abcdef");
    await mounted.submitFormAndSettle(mounted.one<HTMLFormElement>("form"));

    expect(mounted.container.textContent).toContain("Affected records");
    expect(mounted.container.textContent).toContain("3");
    expect(mounted.container.textContent).toContain("11");

    const cancelButton = mounted
      .all("button")
      .find((b) => b.textContent === "Cancel") as HTMLButtonElement;
    await mounted.pressAndSettle(cancelButton);

    expect(h.confirmCalls).toEqual([]);
    expect(mounted.container.textContent).not.toContain("Affected records");
    expect(document.activeElement).toBe(
      mounted.one<HTMLInputElement>('input[name="referenceCode"]'),
    );
  });

  it("opens accessible confirmation modal, supports Escape closing, and restores focus", async () => {
    mounted = await mountWorkflow();
    setInput(mounted, 'input[name="referenceCode"]', "0123456789abcdef0123456789abcdef");
    await mounted.submitFormAndSettle(mounted.one<HTMLFormElement>("form"));

    const openBtn = mounted
      .all("button")
      .find((b) => b.textContent === "Confirm permanent removal") as HTMLButtonElement;
    await mounted.pressAndSettle(openBtn);

    const dialog = mounted.one<HTMLElement>('[role="dialog"]');
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const passwordInput = mounted.one<HTMLInputElement>('input[name="reauthCredential"]');
    expect(document.activeElement).toBe(passwordInput);

    // Shift+Tab from first focusable inside dialog wraps to last focusable inside dialog.
    const cancelBtn = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Cancel",
    )!;
    const closeBtn = mounted.one<HTMLButtonElement>('[aria-label="Close confirmation dialog"]');
    closeBtn.focus();
    mounted.dispatch(
      document.documentElement,
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
    );
    expect(document.activeElement).toBe(cancelBtn);

    mounted.dispatch(
      document.documentElement,
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await mounted.settle();

    expect(mounted.all('[role="dialog"]')).toHaveLength(0);
    expect(document.activeElement).toBe(openBtn);
    expect(h.confirmCalls).toEqual([]);
  });

  it("keeps dialog open on failed reauth, then removes and clears preview on success", async () => {
    mounted = await mountWorkflow();
    setInput(mounted, 'input[name="referenceCode"]', "0123456789abcdef0123456789abcdef");
    await mounted.submitFormAndSettle(mounted.one<HTMLFormElement>("form"));

    const openBtn = mounted
      .all("button")
      .find((b) => b.textContent === "Confirm permanent removal") as HTMLButtonElement;
    await mounted.pressAndSettle(openBtn);

    h.confirmBehaviour = { kind: "reauth_failed" };
    setInput(mounted, 'input[name="reauthCredential"]', "wrong-key");
    const dialogForm = mounted.one<HTMLFormElement>('[role="dialog"] form');
    await mounted.submitFormAndSettle(dialogForm);

    expect(mounted.all('[role="dialog"]')).toHaveLength(1);
    const pw = mounted.one<HTMLInputElement>('input[name="reauthCredential"]');
    expect(pw.value).toBe("");
    expect(pw.getAttribute("aria-invalid")).toBe("true");
    expect(mounted.one('[role="dialog"]').textContent).toContain(
      "That credential was not accepted.",
    );

    h.confirmBehaviour = { kind: "removed" };
    setInput(mounted, 'input[name="reauthCredential"]', "valid-key");
    await mounted.submitFormAndSettle(mounted.one<HTMLFormElement>('[role="dialog"] form'));

    expect(mounted.all('[role="dialog"]')).toHaveLength(0);
    expect(mounted.container.textContent).toContain("Attempt permanently removed");
    expect(mounted.container.textContent).toContain("Removed 3 batches and 11 answers");
    expect(mounted.one<HTMLInputElement>('input[name="referenceCode"]').value).toBe("");
  });

  it("clears stale preview and prompts new lookup on stale or invalid ticket", async () => {
    mounted = await mountWorkflow();
    setInput(mounted, 'input[name="referenceCode"]', "0123456789abcdef0123456789abcdef");
    await mounted.submitFormAndSettle(mounted.one<HTMLFormElement>("form"));

    const openBtn = mounted
      .all("button")
      .find((b) => b.textContent === "Confirm permanent removal") as HTMLButtonElement;
    await mounted.pressAndSettle(openBtn);

    h.confirmBehaviour = { kind: "stale" };
    setInput(mounted, 'input[name="reauthCredential"]', "valid-key");
    await mounted.submitFormAndSettle(mounted.one<HTMLFormElement>('[role="dialog"] form'));

    expect(mounted.all('[role="dialog"]')).toHaveLength(0);
    expect(mounted.container.textContent).not.toContain("Affected records");
    expect(mounted.container.textContent).toContain("affected counts changed");
  });
});
