"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { clearStoredValidatorId, readStoredValidatorId } from "@/lib/validators/browser-identity";
import { getWithdrawalReferenceAction } from "@/lib/validators/withdrawal-actions";
import type { WithdrawalReferenceFailureReason } from "@/lib/validators/withdrawal-actions-core";
import { WITHDRAWAL_EFFECT_NOTE, WITHDRAWAL_EMAIL } from "@/lib/validators/withdrawal-copy";

import styles from "./withdrawal-reference.module.css";

type LookupState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly referenceCode: string }
  | { readonly kind: "not_available" }
  | { readonly kind: "failed"; readonly reason: WithdrawalReferenceFailureReason };

type CopyStatus = "idle" | "copied" | "manual";

const FOCUSABLE = 'a[href], summary, button:not([disabled]), [tabindex]:not([tabindex="-1"])';

function failureMessage(reason: WithdrawalReferenceFailureReason): string {
  switch (reason) {
    case "not_configured":
      return "Reference code lookup is unavailable because the study database is not open right now.";
    case "throttled":
      return "Too many lookup requests just now. Wait a moment, then try again.";
    case "invalid":
      return "This session identifier could not be verified. Any saved answers remain stored.";
    case "persistence":
      return "Could not load your reference code right now. Try again in a moment.";
  }
}

async function copyTextWithFallback(
  text: string,
  codeElement: HTMLElement | null,
): Promise<CopyStatus> {
  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return "copied";
    } catch {
      // Fall through to manual selection guidance.
    }
  }
  if (codeElement !== null && typeof window !== "undefined") {
    try {
      const selection = window.getSelection();
      if (selection !== null && typeof document.createRange === "function") {
        const range = document.createRange();
        range.selectNodeContents(codeElement);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    } catch {
      // Selection API unavailable in this environment; code text remains visible.
    }
  }
  return "manual";
}

function DisclosureParagraphs({ linkClassName }: { readonly linkClassName: string }) {
  return (
    <>
      <p className={linkClassName === styles.emailLink ? styles.copy : styles.sheetCopy}>
        Keep your code private. To withdraw all answers from this session, email your code to{" "}
        <a href={`mailto:${WITHDRAWAL_EMAIL}`} className={linkClassName}>
          {WITHDRAWAL_EMAIL}
        </a>
        . Emailing links your address to this session.
      </p>
      <details className={linkClassName === styles.emailLink ? styles.copy : styles.sheetMuted}>
        <summary className={linkClassName}>Privacy and removal limits</summary>
        No name or reason needed. We don’t store your email with your answers. Anyone with your code
        can request removal. Without it, we may be unable to find your answers.{" "}
        {WITHDRAWAL_EFFECT_NOTE}
      </details>
    </>
  );
}

export interface WithdrawalReferenceCardProps {
  /** Whether persisted answers are confirmed so lookup may run. */
  readonly ready?: boolean;
  /** Optional active attempt id; when omitted, read from session storage after mount. */
  readonly activeAttemptId?: string | null;
}

/**
 * Inline private reference code and withdrawal instructions shown on the finished-batch screen.
 */
export function WithdrawalReferenceCard({
  ready = true,
  activeAttemptId,
}: WithdrawalReferenceCardProps) {
  const headingId = useId();
  const codeRef = useRef<HTMLElement>(null);
  const [state, setState] = useState<LookupState>({ kind: "idle" });
  const [copyStatus, setCopyStatus] = useState<CopyStatus>("idle");
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void Promise.resolve().then(async () => {
      if (cancelled) return;
      setState({ kind: "loading" });
      setCopyStatus("idle");
      const attemptId = activeAttemptId !== undefined ? activeAttemptId : readStoredValidatorId();
      if (attemptId === null) {
        if (!cancelled) setState({ kind: "not_available" });
        return;
      }
      try {
        const result = await getWithdrawalReferenceAction({ activeAttemptId: attemptId });
        if (cancelled) return;
        if (result.status === "ready") {
          setState({ kind: "ready", referenceCode: result.referenceCode });
        } else if (result.status === "not_available") {
          setState({ kind: "not_available" });
        } else {
          setState({ kind: "failed", reason: result.reason });
        }
      } catch {
        if (!cancelled) setState({ kind: "failed", reason: "persistence" });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [ready, activeAttemptId, retryCount]);

  return (
    <section className={styles.card} aria-labelledby={headingId} data-withdrawal-panel="finished">
      <h3 id={headingId} className={styles.heading}>
        Private withdrawal reference
      </h3>

      {!ready || state.kind === "idle" || state.kind === "loading" ? (
        <p className={styles.status} role="status">
          Preparing your session reference code...
        </p>
      ) : null}

      {state.kind === "ready" ? (
        <div className={styles.codeRow}>
          <code ref={codeRef} className={styles.codeBox} data-withdrawal-code="true">
            {state.referenceCode}
          </code>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => {
              void copyTextWithFallback(state.referenceCode, codeRef.current).then(setCopyStatus);
            }}
          >
            {copyStatus === "copied" ? "Copied" : "Copy code"}
          </button>
        </div>
      ) : null}

      {state.kind === "ready" && copyStatus === "copied" ? (
        <p className={`${styles.status} ${styles.statusOk}`} role="status">
          Reference code copied. Keep it private until you no longer need it.
        </p>
      ) : null}

      {state.kind === "ready" && copyStatus === "manual" ? (
        <p className={styles.status} role="status">
          Clipboard unavailable. Select and copy the code above manually.
        </p>
      ) : null}

      {state.kind === "not_available" ? (
        <p className={styles.copy}>
          No private reference code is available for this browser session yet. A code is issued once
          your first answer is saved.
        </p>
      ) : null}

      {state.kind === "failed" ? (
        <div className={styles.actions}>
          <p className={styles.alert} role="alert">
            {failureMessage(state.reason)}
          </p>
          {state.reason !== "not_configured" ? (
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => setRetryCount((count) => count + 1)}
            >
              Try again
            </button>
          ) : null}
        </div>
      ) : null}

      <DisclosureParagraphs linkClassName={styles.emailLink} />
    </section>
  );
}

export interface WithdrawalSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly returnFocusTo: { readonly current: HTMLElement | null };
  /** Optional pre-lookup step (e.g. draining pending background saves) before fetching code. */
  readonly onBeforeLookup?: () => Promise<boolean>;
  /** Optional early-stop handler; clears browser attempt access first and navigates away. */
  readonly onEndSession?: () => void;
  /** Disables early session retirement while unsaved entries remain parked in the queue. */
  readonly hasUnsaved?: boolean;
}

/**
 * Accessible modal sheet presenting withdrawal instructions and the current attempt's
 * reference code if at least one answer has been saved.
 */
export function WithdrawalSheet({
  open,
  onClose,
  returnFocusTo,
  onBeforeLookup,
  onEndSession,
  hasUnsaved = false,
}: WithdrawalSheetProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  const onBeforeLookupRef = useRef(onBeforeLookup);
  const [state, setState] = useState<LookupState>({ kind: "idle" });
  const [copyStatus, setCopyStatus] = useState<CopyStatus>("idle");
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    onCloseRef.current = onClose;
    onBeforeLookupRef.current = onBeforeLookup;
  });

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const root = dialog?.closest(".sd") ?? document.body;
    const inerted = Array.from(root.querySelectorAll<HTMLElement>(".sd-stage")).filter(
      (node) => !dialog?.contains(node),
    );
    for (const node of inerted) node.setAttribute("inert", "");
    dialog?.focus();

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || dialog === null || dialog === undefined) return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    const returnTarget = returnFocusTo.current;
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      for (const node of inerted) node.removeAttribute("inert");
      returnTarget?.focus();
    };
  }, [open, returnFocusTo]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void Promise.resolve().then(async () => {
      if (cancelled) return;
      setState({ kind: "loading" });
      setCopyStatus("idle");
      try {
        if (onBeforeLookupRef.current !== undefined) {
          await onBeforeLookupRef.current();
          if (cancelled) return;
        }
        const stored = readStoredValidatorId();
        if (stored === null) {
          setState({ kind: "not_available" });
          return;
        }
        const result = await getWithdrawalReferenceAction({ activeAttemptId: stored });
        if (cancelled) return;
        if (result.status === "ready") {
          setState({ kind: "ready", referenceCode: result.referenceCode });
        } else if (result.status === "not_available") {
          setState({ kind: "not_available" });
        } else {
          setState({ kind: "failed", reason: result.reason });
        }
      } catch {
        if (!cancelled) setState({ kind: "failed", reason: "persistence" });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, retryCount]);

  if (!open) return null;

  const host = typeof document === "undefined" ? null : document;
  if (host === null) return null;
  const portalRoot = returnFocusTo.current?.closest(".sd") ?? host.body;

  return createPortal(
    <div className={styles.scrim}>
      <div
        ref={dialogRef}
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-withdrawal-dialog="true"
      >
        <div className={styles.sheetHead}>
          <h2 id={titleId}>Withdrawal instructions</h2>
        </div>

        <div className={styles.sheetBody} tabIndex={0}>
          {state.kind === "loading" || state.kind === "idle" ? (
            <p className={styles.sheetCopy} role="status">
              Checking your session reference code...
            </p>
          ) : null}

          {state.kind === "ready" ? (
            <>
              <code ref={codeRef} className={styles.sheetCodeBox} data-withdrawal-code="true">
                {state.referenceCode}
              </code>
              <div>
                <button
                  type="button"
                  className={styles.sheetCopyBtn}
                  onClick={() => {
                    void copyTextWithFallback(state.referenceCode, codeRef.current).then(
                      setCopyStatus,
                    );
                  }}
                >
                  {copyStatus === "copied" ? "Copied" : "Copy code"}
                </button>
              </div>
              {copyStatus === "copied" ? (
                <p className={styles.sheetCopy} role="status">
                  Reference code copied. Keep it private until you no longer need it.
                </p>
              ) : null}
              {copyStatus === "manual" ? (
                <p className={styles.sheetCopy} role="status">
                  Clipboard unavailable. Select and copy the code above manually.
                </p>
              ) : null}
            </>
          ) : null}

          {state.kind === "not_available" ? (
            <p className={styles.sheetCopy}>
              No answers have been saved in this session yet. Once your first answer is saved, your
              private reference code will appear here.
            </p>
          ) : null}

          {state.kind === "failed" ? (
            <>
              <p className={styles.sheetAlert} role="alert">
                {failureMessage(state.reason)}
              </p>
              {state.reason !== "not_configured" ? (
                <div>
                  <button
                    type="button"
                    className={styles.sheetCopyBtn}
                    onClick={() => setRetryCount((count) => count + 1)}
                  >
                    Try again
                  </button>
                </div>
              ) : null}
            </>
          ) : null}

          <DisclosureParagraphs linkClassName={styles.sheetEmail} />

          {hasUnsaved ? (
            <p className={styles.sheetAlert} role="alert">
              An answer could not be saved yet. Close this dialog to retry or go back to that
              sentence before ending your session.
            </p>
          ) : null}
        </div>

        <div className={styles.sheetFoot}>
          {onEndSession !== undefined ? (
            <button
              type="button"
              className={styles.sheetGhostBtn}
              disabled={state.kind === "loading" || hasUnsaved}
              onClick={() => {
                clearStoredValidatorId();
                onClose();
                onEndSession();
              }}
            >
              End session
            </button>
          ) : null}
          <button type="button" className={styles.sheetPrimaryBtn} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>,
    portalRoot,
  );
}

export function WithdrawalTriggerButton({
  onClick,
  buttonRef,
  label = "Withdraw or stop",
}: {
  readonly onClick: () => void;
  readonly buttonRef: React.RefObject<HTMLButtonElement | null>;
  readonly label?: string;
}) {
  return (
    <div className={styles.triggerBar}>
      <button
        ref={buttonRef}
        type="button"
        className={styles.trigger}
        aria-haspopup="dialog"
        onClick={onClick}
      >
        {label}
      </button>
    </div>
  );
}
