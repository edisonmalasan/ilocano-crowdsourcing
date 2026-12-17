"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { ConsentSheet, renderTextWithStudyEmail } from "@/components/night/consent-sheet";
import { WithdrawalReferenceCard } from "@/components/validation/withdrawal-reference";
import { translatorFor } from "@/lib/i18n/copy";
import { clearStoredValidatorId } from "@/lib/validators/browser-identity";
import {
  CONSENT_AGREEMENT_LABEL,
  CONSENT_NOTICE,
  CONSENT_NOTICE_LABELS,
  CONSENT_RENEWAL_PRIVACY_NOTE,
} from "@/lib/validators/consent";

export interface ConsentRequiredProps {
  readonly headingLevel?: "h2" | "h3";
  /** True when the surrounding view already renders WithdrawalReferenceCard (e.g. FinishedBatch). */
  readonly hasInlineReference?: boolean;
  /** Called after clearing local attempt access when the participant declines and ends session. */
  readonly onDeclineEndSession?: () => void;
}

/** A screened attempt keeps its identity while its participant reviews, renews, or declines the notice. */
export function ConsentRequired({
  headingLevel: Heading = "h2",
  hasInlineReference = false,
  onDeclineEndSession,
}: ConsentRequiredProps = {}) {
  const t = translatorFor("en");
  const router = useRouter();
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [declined, setDeclined] = useState(false);
  const noticeTriggerRef = useRef<HTMLButtonElement>(null);

  function endSession(): void {
    clearStoredValidatorId();
    if (onDeclineEndSession !== undefined) {
      onDeclineEndSession();
      return;
    }
    router.push("/");
  }

  if (declined) {
    return (
      <section className="sd-notice" aria-labelledby="consent-required-heading">
        <Heading id="consent-required-heading">{t("consent.declined.heading")}</Heading>
        <p>{t("consent.declined.body")}</p>
        {hasInlineReference ? (
          <p>{t("consent.declined.referenceBelow")}</p>
        ) : (
          <WithdrawalReferenceCard ready={true} />
        )}
        <div className="sd-acts">
          <Link href="/start" className={hasInlineReference ? "sd-lnk" : "sd-cta sd-cta-link"}>
            {t("consent.cta")}
          </Link>
          {!hasInlineReference ? (
            <button type="button" className="sd-ghost" onClick={endSession}>
              {t("consent.declined.endSession")}
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <>
      <section className="sd-notice" aria-labelledby="consent-required-heading">
        <Heading id="consent-required-heading">{t("consent.heading")}</Heading>
        <p>{t("consent.onward")}</p>
        <div className="sd-renewal-box">
          <ul className="sd-renewal-list">
            {CONSENT_NOTICE.map((paragraph, index) => (
              <li key={paragraph}>
                <b>{CONSENT_NOTICE_LABELS[index]}</b>
                {renderTextWithStudyEmail(paragraph, "sd-inline-lnk")}
              </li>
            ))}
          </ul>
          <p className="sd-renewal-note">{CONSENT_RENEWAL_PRIVACY_NOTE}</p>
          <p className="sd-renewal-agree">{CONSENT_AGREEMENT_LABEL}</p>
          <button
            ref={noticeTriggerRef}
            type="button"
            className="sd-lnk"
            aria-haspopup="dialog"
            onClick={() => setNoticeOpen(true)}
          >
            {t("consent.readNotice")}
          </button>
        </div>
        <div className="sd-acts">
          <Link href="/start" className="sd-cta sd-cta-link">
            {t("consent.cta")}
          </Link>
          <button type="button" className="sd-ghost" onClick={() => setDeclined(true)}>
            {t("consent.decline")}
          </button>
        </div>
      </section>
      <ConsentSheet
        open={noticeOpen}
        onClose={() => setNoticeOpen(false)}
        returnFocusTo={noticeTriggerRef}
        heading={t("consent.sheet.title")}
        closeLabel={t("consent.sheet.close")}
      />
    </>
  );
}
