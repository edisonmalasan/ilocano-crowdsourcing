"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useSyncExternalStore, useTransition } from "react";

import { CONSENT_NOTICE_VERSION } from "@/lib/validators/consent";

import { ConsentSheet } from "@/components/night/consent-sheet";
import { LevelChoices } from "@/components/night/level-choices";
import { WithdrawalSheet } from "@/components/validation/withdrawal-reference";
import type { InterfaceLocale } from "@/lib/domain/locale";
import { PROFICIENCY_LABEL_KEYS, translatorFor } from "@/lib/i18n/copy";
import {
  clearStoredValidatorId,
  readStoredValidatorId,
  writeStoredValidatorId,
} from "@/lib/validators/browser-identity";
import {
  acceptConsentAction,
  enrollValidatorAction,
  resumeValidatorAction,
} from "@/lib/validators/actions";
import {
  decideEnrollment,
  decideResume,
  firstActionFor,
  type TerminalDecision,
} from "@/lib/validators/onboarding-flow";
import {
  ILOCANO_PROFICIENCY_CHOICES,
  toIlocanoProficiency,
  type IlocanoProficiency,
} from "@/schemas/validator";

export interface ScreeningFormProps {
  readonly locale: InterfaceLocale;
}

export function ScreeningForm({ locale }: ScreeningFormProps) {
  const t = translatorFor(locale);
  const router = useRouter();
  const consentStatementId = useId();
  const consentCheckboxId = useId();
  const compactStatementId = useId();
  const submitErrorId = useId();
  const consentTrigger = useRef<HTMLButtonElement>(null);
  const withdrawalTrigger = useRef<HTMLButtonElement>(null);
  const [consentOpen, setConsentOpen] = useState(false);
  const [withdrawalOpen, setWithdrawalOpen] = useState(false);
  const [consentChecked, setConsentChecked] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const holdsAttempt = useSyncExternalStore(
    () => () => {},
    () => readStoredValidatorId() !== null,
    () => false,
  );
  const inFlight = useRef(false);
  const [selection, setSelection] = useState<IlocanoProficiency | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function apply(decision: TerminalDecision): void {
    if (decision.kind === "ready") {
      if (decision.validatorId === null) {
        setNotice(t("screening.resumed"));
      } else {
        writeStoredValidatorId(decision.validatorId);
      }
      router.push("/validate");
      return;
    }

    if (decision.kind === "error") {
      setError(decision.message);
      return;
    }

    setNotice(decision.message);
  }

  async function enroll(answer: IlocanoProficiency): Promise<void> {
    const result = await enrollValidatorAction({
      ilocanoProficiency: answer,
      consentAccepted: true,
      consentVersion: CONSENT_NOTICE_VERSION,
    });
    if (result.status === "failed" && result.reason === "invalid") {
      setConsentError(t("consent.stale"));
    }
    apply(decideEnrollment(result, t));
  }

  async function submit(answer: IlocanoProficiency): Promise<void> {
    setError(null);
    setNotice(null);

    const stored = readStoredValidatorId();
    if (firstActionFor(stored) === "enroll" || stored === null) {
      await enroll(answer);
      return;
    }

    const decision = decideResume(await resumeValidatorAction({ storedId: stored }), answer, t);

    if (decision.kind === "ready") {
      const consent = await acceptConsentAction({
        storedId: stored,
        consentAccepted: true,
        consentVersion: CONSENT_NOTICE_VERSION,
      });
      if (consent.status === "accepted") {
        apply(decision);
        return;
      }
      if (consent.reason === "absent" || consent.reason === "screening_required") {
        clearStoredValidatorId();
        await enroll(answer);
        return;
      }
      setConsentError(
        t(
          consent.reason === "invalid"
            ? "consent.stale"
            : consent.reason === "not_configured"
              ? "consent.notConfigured"
              : consent.reason === "throttled"
                ? "consent.throttled"
                : "consent.failure",
        ),
      );
      return;
    }
    if (decision.kind !== "enroll-fresh") {
      apply(decision);
      return;
    }
    clearStoredValidatorId();
    await enroll(answer);
  }

  function run(compact: boolean): void {
    if (inFlight.current || selection === null) return;
    if (!compact && !consentChecked) return;
    setConsentError(null);
    const answer = selection;
    inFlight.current = true;
    startTransition(async () => {
      try {
        await submit(answer);
      } finally {
        inFlight.current = false;
      }
    });
  }

  const alertText = consentError ?? error;

  function consentLink(desktop: boolean) {
    return (
      <button
        type="button"
        className="sd-lnk"
        aria-haspopup="dialog"
        onClick={(event) => {
          consentTrigger.current = event.currentTarget;
          setConsentOpen(true);
        }}
      >
        {t(desktop ? "welcome.consentNotice" : "welcome.agree.link")}
      </button>
    );
  }

  function startButton(desktop: boolean) {
    const statementId = desktop ? consentStatementId : compactStatementId;
    return (
      <button
        type="submit"
        data-compact-start={desktop ? undefined : ""}
        className="sd-cta"
        disabled={isPending || selection === null || (desktop && !consentChecked)}
        aria-describedby={alertText ? `${statementId} ${submitErrorId}` : statementId}
        aria-busy={isPending ? true : undefined}
      >
        {isPending ? t("screening.submitting") : t("welcome.agree")}
      </button>
    );
  }

  return (
    <>
      <form
        className="sd-main sd-onboarding"
        onSubmit={(event) => {
          event.preventDefault();
          const submitter = (event.nativeEvent as SubmitEvent).submitter;
          run(submitter?.hasAttribute("data-compact-start") === true);
        }}
        noValidate
      >
        <div className="sd-hd">
          <h1>{t("welcome.title")}</h1>
        </div>

        <div className="sd-onboarding-panel">
          <LevelChoices
            legend={t("welcome.levelLegend")}
            approvedQuestion={t("screening.question")}
            options={ILOCANO_PROFICIENCY_CHOICES.map((choice) => ({
              value: choice.value,
              label: t(PROFICIENCY_LABEL_KEYS[choice.value]),
            }))}
            value={selection}
            disabled={isPending}
            hint={t("welcome.levelHint")}
            onChange={(value) => {
              setSelection(toIlocanoProficiency(value));
              setError(null);
              setConsentError(null);
            }}
          />

          <div className="sd-go sd-go-desktop">
            <div className="sd-consent-summary">
              <input
                id={consentCheckboxId}
                type="checkbox"
                checked={consentChecked}
                disabled={isPending}
                onChange={(event) => setConsentChecked(event.currentTarget.checked)}
                aria-labelledby={consentStatementId}
              />
              <p id={consentStatementId}>
                <label htmlFor={consentCheckboxId}>{t("welcome.agree.before")}</label>
                {consentLink(true)}
                {t("welcome.agree.after")}
              </p>
            </div>
            {startButton(true)}
          </div>
          <div className="sd-go sd-go-compact">
            {startButton(false)}
            <p id={compactStatementId} className="sd-fine">
              {t("welcome.agree.before")}
              {consentLink(false)}
              {t("welcome.agree.after")}
            </p>
          </div>
          {alertText ? (
            <p id={submitErrorId} role="alert" className="sd-alert">
              {alertText}
            </p>
          ) : null}
          {notice ? (
            <p className="sd-hint" role="status">
              {notice}
            </p>
          ) : null}
          {holdsAttempt ? (
            <div className="sd-renewal-decline">
              <button
                ref={withdrawalTrigger}
                type="button"
                className="sd-lnk"
                aria-haspopup="dialog"
                disabled={isPending}
                onClick={() => setWithdrawalOpen(true)}
              >
                {t("consent.declineViewCode")}
              </button>
            </div>
          ) : null}
        </div>
      </form>

      <ConsentSheet
        open={consentOpen}
        onClose={() => setConsentOpen(false)}
        returnFocusTo={consentTrigger}
        heading={t("consent.sheet.title")}
        closeLabel={t("consent.sheet.close")}
      />
      <WithdrawalSheet
        open={withdrawalOpen}
        onClose={() => setWithdrawalOpen(false)}
        returnFocusTo={withdrawalTrigger}
        onEndSession={() => router.push("/")}
      />
    </>
  );
}
