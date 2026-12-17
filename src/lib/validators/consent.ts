import { WITHDRAWAL_DISCLOSURE, WITHDRAWAL_EFFECT_NOTE, WITHDRAWAL_EMAIL } from "./withdrawal-copy";

/** Exact notice version sent with an explicit agreement. No browser persistence. */
export const CONSENT_NOTICE_VERSION = "2026-12-18-v4" as const;

export const CONSENT_AGE_REQUIREMENT = "You must be an adult aged 18 or older to take part.";

export const CONSENT_NOTICE_LABELS = ["The purpose.", "Who uses it.", "Your choice."] as const;

export const CONSENT_NOTICE = [
  "You must be an adult aged 18 or older to take part. This study is for the Sadino undergraduate thesis at Saint Louis University, checking synthetic Ilocano local-navigation sentences. Each batch has up to five sentences and usually takes a few minutes. You rate each sentence, edit an Ilocano correction when needed, and may add optional English or Filipino translations or skip translation.",
  "The research team reviews your responses, stores your self-reported Ilocano proficiency, ratings, corrections, and optional translations separately from the original synthetic sentences, and includes them in thesis research exports. We do not ask for your name, email address, student ID, phone number, or signature on the website. The website records this notice version and agreement time against your anonymous session, which does not identify a distinct person.",
  `Taking part is voluntary, and you can stop at any time; stopping leaves any already-saved answers in place. There is no payment, compensation, or direct benefit, and possible risks are mild fatigue from reading sentences and the low risk of unauthorized data exposure. Selecting Agree and start gives consent, while closing this notice gives none. If you have questions before agreeing, email ${WITHDRAWAL_EMAIL}. After your first saved answer, you can copy your private reference code and reuse it across batches in the same session. ${WITHDRAWAL_DISCLOSURE} ${WITHDRAWAL_EFFECT_NOTE}`,
] as const;

export const CONSENT_RENEWAL_PRIVACY_NOTE =
  "Returning sessions keep earlier responses, prior consent records, and existing withdrawal reference codes intact. Agreeing records the current notice version and agreement time against your anonymous session.";

export const CONSENT_AGREEMENT_LABEL =
  "I have read how my data will be used and agree to take part in this study.";

export function hasCurrentConsent(profile: {
  readonly consentVersion?: string | null;
  readonly consentAcceptedAt?: string | null;
}): boolean {
  return (
    profile.consentVersion === CONSENT_NOTICE_VERSION &&
    typeof profile.consentAcceptedAt === "string" &&
    Number.isFinite(Date.parse(profile.consentAcceptedAt))
  );
}
