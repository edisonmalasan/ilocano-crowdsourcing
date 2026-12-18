import { WITHDRAWAL_DISCLOSURE, WITHDRAWAL_EFFECT_NOTE, WITHDRAWAL_EMAIL } from "./withdrawal-copy";

/** Exact notice version sent with an explicit agreement. No browser persistence. */
export const CONSENT_NOTICE_VERSION = "2026-12-18-v5" as const;

export const CONSENT_AGE_REQUIREMENT = "You must be an adult aged 18 or older to take part.";

export const CONSENT_NOTICE_LABELS = [
  "Who can join",
  "What you’ll do",
  "Risks and benefits",
  "How we use your answers",
  "How long we keep your answers",
  "Your choice",
  "How to withdraw",
] as const;

export const CONSENT_NOTICE = [
  "You must be an adult aged 18 or older to take part. For the Sadino thesis at Saint Louis University, we are checking whether computer-generated Ilocano directions sound natural and are correct.",
  "Each batch has up to five sentences and takes a few minutes. Rate each sentence and correct it when needed. You can add optional English or Filipino translations, give both, or skip translation.",
  "There is no payment, compensation, or direct benefit. You may feel mild fatigue. As with any online survey, there is a small risk of unauthorized data exposure.",
  "The research team reviews your responses and exports them for the thesis. We store your Ilocano proficiency, ratings, corrections and translations separately from the original sentences. We record the notice version and agreement time for your anonymous session. The website asks for no name, contact details or signature.",
  "We will keep your individual responses securely until Thesis 2 receives final approval, including any required revisions. We expect approval in May 2027. From the date of final approval, we will archive your responses for five years. Only the research team will have access to the archive. At the end of those five years, we will securely delete your individual responses.",
  `Taking part is voluntary. You can stop at any time without penalty. If you have questions, email ${WITHDRAWAL_EMAIL} before deciding. You give consent by selecting “Agree and start”. Closing this notice does not give consent.`,
  `Stopping leaves saved answers in the study. Copy your private reference code after your first saved answer. It covers every batch in this session. ${WITHDRAWAL_DISCLOSURE} ${WITHDRAWAL_EFFECT_NOTE}`,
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
