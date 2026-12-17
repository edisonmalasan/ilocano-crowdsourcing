"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, useTransition } from "react";

import { Button, buttonClasses, linkButtonClasses } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, controlClasses } from "@/components/ui/field";
import { RESEARCHER_HOME, RESEARCHER_SIGN_IN } from "@/lib/admin/routes";
import { confirmWithdrawalAction, previewWithdrawalAction } from "@/lib/admin/withdrawal-actions";
import { normalizeReferenceCode, type WithdrawalPreviewRecord } from "@/schemas/withdrawal";

import styles from "./withdrawals.module.css";

type OutcomeBanner =
  | {
      readonly kind: "removed";
      readonly batches: number;
      readonly answers: number;
      readonly message: string;
    }
  | { readonly kind: "alert"; readonly message: string; readonly requireSignIn?: boolean };

const CODE_FIELD = "referenceCode";
const CREDENTIAL_FIELD = "reauthCredential";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function WithdrawalWorkflow() {
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [preview, setPreview] = useState<WithdrawalPreviewRecord | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [banner, setBanner] = useState<OutcomeBanner | null>(null);

  const [isLookupPending, startLookupTransition] = useTransition();
  const [isConfirmPending, startConfirmTransition] = useTransition();

  const lookupInFlight = useRef(false);
  const confirmInFlight = useRef(false);
  const lastFocusedTicketRef = useRef<string | null>(null);

  const mainRegionRef = useRef<HTMLDivElement>(null);
  const codeInputRef = useRef<HTMLInputElement>(null);
  const previewHeadingRef = useRef<HTMLHeadingElement>(null);
  const openConfirmBtnRef = useRef<HTMLButtonElement>(null);
  const outcomeBannerRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const credentialInputRef = useRef<HTMLInputElement>(null);
  const isConfirmPendingRef = useRef(false);

  const dialogTitleId = useId();
  const dialogDescId = useId();

  useEffect(() => {
    isConfirmPendingRef.current = isConfirmPending;
  }, [isConfirmPending]);

  // Move focus to the preview heading only when a new preview appears, not when closing the modal.
  useEffect(() => {
    if (preview === null) {
      lastFocusedTicketRef.current = null;
      return;
    }
    if (!confirmOpen && preview.ticket !== lastFocusedTicketRef.current) {
      lastFocusedTicketRef.current = preview.ticket;
      previewHeadingRef.current?.focus();
    }
  }, [preview, confirmOpen]);

  // Move keyboard focus to the status/alert banner after an outcome closes the modal or finishes.
  useEffect(() => {
    if (banner !== null && !confirmOpen) {
      outcomeBannerRef.current?.focus();
    }
  }, [banner, confirmOpen]);

  // Modal dialog focus trap, Escape closing, background inert, and focus restoration.
  useEffect(() => {
    if (!confirmOpen) return;
    const dialog = dialogRef.current;
    const mainRegion = mainRegionRef.current;
    mainRegion?.setAttribute("inert", "");
    credentialInputRef.current?.focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (!isConfirmPendingRef.current) {
          event.preventDefault();
          setConfirmError(null);
          if (credentialInputRef.current) credentialInputRef.current.value = "";
          setConfirmOpen(false);
        }
        return;
      }

      if (event.key !== "Tab" || dialog === null) return;
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;

      if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    const returnButton = openConfirmBtnRef.current;
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      mainRegion?.removeAttribute("inert");
      if (returnButton?.isConnected) {
        returnButton.focus();
      }
    };
  }, [confirmOpen]);

  function handleLookupSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lookupInFlight.current || confirmInFlight.current) return;

    const formData = new FormData(event.currentTarget);
    const rawCode = formData.get(CODE_FIELD);
    const submittedCode = typeof rawCode === "string" ? rawCode : "";

    setLookupError(null);
    setBanner(null);

    if (normalizeReferenceCode(submittedCode) === null) {
      setLookupError("Enter a valid 32-character hexadecimal reference code.");
      return;
    }

    lookupInFlight.current = true;
    startLookupTransition(async () => {
      try {
        const result = await previewWithdrawalAction({ referenceCode: submittedCode });
        if (result.status === "preview") {
          setPreview(result.preview);
          setConfirmOpen(false);
          setConfirmError(null);
          return;
        }
        setPreview(null);
        if (result.status === "unauthorized") {
          setBanner({ kind: "alert", message: result.message, requireSignIn: true });
          return;
        }
        if (result.status === "invalid_code" || result.status === "not_found") {
          setLookupError(result.message);
          return;
        }
        setBanner({ kind: "alert", message: result.message });
      } catch {
        setPreview(null);
        setBanner({
          kind: "alert",
          message: "Could not look up that reference code. Check your connection and try again.",
        });
      } finally {
        lookupInFlight.current = false;
      }
    });
  }

  function handleCancelPreview() {
    if (isConfirmPending || confirmInFlight.current) return;
    setPreview(null);
    setConfirmOpen(false);
    setConfirmError(null);
    if (credentialInputRef.current) credentialInputRef.current.value = "";
    codeInputRef.current?.focus();
  }

  function handleOpenConfirm() {
    if (preview === null || isLookupPending || lookupInFlight.current) return;
    setConfirmError(null);
    if (credentialInputRef.current) credentialInputRef.current.value = "";
    setConfirmOpen(true);
  }

  function handleCloseDialog() {
    if (isConfirmPending || confirmInFlight.current) return;
    setConfirmError(null);
    if (credentialInputRef.current) credentialInputRef.current.value = "";
    setConfirmOpen(false);
  }

  function handleConfirmSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (preview === null || confirmInFlight.current) return;

    const formData = new FormData(event.currentTarget);
    const rawCredential = formData.get(CREDENTIAL_FIELD);
    const submittedCredential = typeof rawCredential === "string" ? rawCredential : "";

    confirmInFlight.current = true;
    setConfirmError(null);

    const activePreview = preview;

    startConfirmTransition(async () => {
      try {
        const result = await confirmWithdrawalAction({
          ticket: activePreview.ticket,
          credential: submittedCredential,
        });

        if (result.status === "removed") {
          setConfirmOpen(false);
          setPreview(null);
          if (codeInputRef.current) codeInputRef.current.value = "";
          if (credentialInputRef.current) credentialInputRef.current.value = "";
          setLookupError(null);
          setBanner({
            kind: "removed",
            batches: activePreview.batches,
            answers: activePreview.answers,
            message: result.message,
          });
          return;
        }

        if (result.status === "reauth_failed") {
          if (credentialInputRef.current) {
            credentialInputRef.current.value = "";
            credentialInputRef.current.focus();
          }
          setConfirmError(result.message);
          return;
        }

        if (result.status === "stale" || result.status === "invalid") {
          setConfirmOpen(false);
          setPreview(null);
          if (credentialInputRef.current) credentialInputRef.current.value = "";
          setBanner({ kind: "alert", message: result.message });
          return;
        }

        if (result.status === "unauthorized") {
          setConfirmOpen(false);
          setPreview(null);
          if (credentialInputRef.current) credentialInputRef.current.value = "";
          setBanner({ kind: "alert", message: result.message, requireSignIn: true });
          return;
        }

        if (result.status === "forbidden") {
          setConfirmOpen(false);
          if (credentialInputRef.current) credentialInputRef.current.value = "";
          setBanner({ kind: "alert", message: result.message });
          return;
        }

        setConfirmError(result.message);
      } catch {
        setConfirmError(
          "Could not complete removal right now. No change was confirmed; try again or cancel to run a new lookup.",
        );
      } finally {
        confirmInFlight.current = false;
      }
    });
  }

  const lookupBusy = isLookupPending || isConfirmPending;

  return (
    <>
      <div ref={mainRegionRef} className={styles.stack}>
        <p className={styles.notice}>
          Removal affects the study database and future exports. It cannot recall earlier downloads,
          backups or published totals.
        </p>

        {banner !== null ? (
          <div
            ref={outcomeBannerRef}
            tabIndex={-1}
            role={banner.kind === "removed" ? "status" : "alert"}
            className={`${styles.banner} ${
              banner.kind === "removed" ? styles.bannerSuccess : styles.bannerAlert
            }`}
          >
            <p className={styles.bannerTitle}>
              {banner.kind === "removed" ? "Attempt permanently removed" : "Action stopped"}
            </p>
            <p className={styles.bannerBody}>{banner.message}</p>
            {banner.kind === "removed" ? (
              <p className={styles.bannerBody}>
                Removed {banner.batches} {banner.batches === 1 ? "batch" : "batches"} and{" "}
                {banner.answers} {banner.answers === 1 ? "answer" : "answers"}. Reservations were
                released and coverage totals now reflect remaining responses.
              </p>
            ) : null}
            {banner.kind === "alert" && banner.requireSignIn ? (
              <p className="mt-2">
                <Link href={RESEARCHER_SIGN_IN} className={linkButtonClasses()}>
                  Go to the researcher sign-in
                </Link>
              </p>
            ) : null}
          </div>
        ) : null}

        <Card as="section" aria-label="Reference code lookup">
          <CardHeader>
            <CardTitle>Look up reference code</CardTitle>
          </CardHeader>
          <CardBody>
            <form
              onSubmit={handleLookupSubmit}
              className="flex flex-col gap-5"
              aria-busy={lookupBusy}
            >
              <Field
                label="Participant reference code"
                name={CODE_FIELD}
                description="Enter the 32-character hexadecimal code provided by the participant. Display hyphens and uppercase letters are accepted."
                error={lookupError ?? undefined}
                required
              >
                {({ id, describedBy, invalid }) => (
                  <input
                    ref={codeInputRef}
                    id={id}
                    name={CODE_FIELD}
                    type="text"
                    onChange={() => {
                      if (lookupError !== null) setLookupError(null);
                    }}
                    aria-describedby={describedBy}
                    aria-invalid={invalid || undefined}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={lookupBusy}
                    required
                    className={controlClasses({ invalid })}
                  />
                )}
              </Field>

              <div className={styles.actionRow}>
                <Button type="submit" disabled={lookupBusy}>
                  {isLookupPending ? "Looking up…" : "Look up code"}
                </Button>
              </div>
            </form>
          </CardBody>
        </Card>

        {preview !== null ? (
          <Card as="section" tone="inset" aria-label="Affected records preview">
            <CardHeader>
              <h2 ref={previewHeadingRef} tabIndex={-1} className="text-heading">
                Affected records
              </h2>
            </CardHeader>
            <CardBody>
              <div className={styles.stack}>
                <p className="text-small text-ink-muted">
                  Review the records tied to this reference code. This preview is bound to your
                  current session, expires shortly, and allows a single removal confirmation.
                </p>

                <dl className={styles.metricsGrid}>
                  <div className={styles.metricCard}>
                    <dt className={styles.metricLabel}>Affected batches</dt>
                    <dd className={styles.metricValue}>{preview.batches}</dd>
                  </div>
                  <div className={styles.metricCard}>
                    <dt className={styles.metricLabel}>Affected answers</dt>
                    <dd className={styles.metricValue}>{preview.answers}</dd>
                  </div>
                </dl>

                <div className={styles.actionRow}>
                  <button
                    ref={openConfirmBtnRef}
                    type="button"
                    className={buttonClasses({ variant: "danger" })}
                    onClick={handleOpenConfirm}
                    disabled={isConfirmPending || isLookupPending}
                    aria-disabled={isConfirmPending || isLookupPending || undefined}
                  >
                    Confirm permanent removal
                  </button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={handleCancelPreview}
                    disabled={isConfirmPending || isLookupPending}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            </CardBody>
          </Card>
        ) : null}

        <p>
          <Link href={RESEARCHER_HOME} className="font-display font-bold underline">
            Back to dashboard
          </Link>
        </p>
      </div>

      {confirmOpen && preview !== null ? (
        <div
          className={styles.dialogBackdrop}
          onClick={(event) => {
            if (event.target === event.currentTarget) handleCloseDialog();
          }}
        >
          <div
            ref={dialogRef}
            className={styles.dialogPanel}
            role="dialog"
            aria-modal="true"
            aria-labelledby={dialogTitleId}
            aria-describedby={dialogDescId}
            tabIndex={-1}
          >
            <div className={styles.dialogHeader}>
              <h2 id={dialogTitleId} className={styles.dialogTitle}>
                Confirm permanent removal
              </h2>
              <button
                type="button"
                className={styles.dialogClose}
                onClick={handleCloseDialog}
                disabled={isConfirmPending}
                aria-label="Close confirmation dialog"
              >
                ×
              </button>
            </div>

            <div className={styles.dialogBody}>
              <p id={dialogDescId} className={styles.dialogWarning}>
                This permanently removes {preview.batches}{" "}
                {preview.batches === 1 ? "batch" : "batches"} and {preview.answers}{" "}
                {preview.answers === 1 ? "answer" : "answers"} from the active study database,
                releases reservations, and updates coverage and future exports. This cannot be
                undone.
              </p>

              <form
                onSubmit={handleConfirmSubmit}
                className="flex flex-col gap-5"
                aria-busy={isConfirmPending}
              >
                <Field
                  label="Researcher access key"
                  name={CREDENTIAL_FIELD}
                  description="Sign in again with your researcher access key to authorize permanent removal."
                  error={confirmError ?? undefined}
                  required
                >
                  {({ id, describedBy, invalid }) => (
                    <input
                      ref={credentialInputRef}
                      id={id}
                      name={CREDENTIAL_FIELD}
                      type="password"
                      onChange={() => {
                        if (confirmError !== null) setConfirmError(null);
                      }}
                      aria-describedby={describedBy}
                      aria-invalid={invalid || undefined}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={isConfirmPending}
                      required
                      className={controlClasses({ invalid })}
                    />
                  )}
                </Field>

                <div className={styles.actionRow}>
                  <Button type="submit" variant="danger" disabled={isConfirmPending}>
                    {isConfirmPending ? "Removing…" : "Permanently remove attempt"}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={handleCloseDialog}
                    disabled={isConfirmPending}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
