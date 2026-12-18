import {
  CONSENT_AGREEMENT_LABEL,
  CONSENT_NOTICE,
  CONSENT_NOTICE_LABELS,
} from "@/lib/validators/consent";
import { renderTextWithStudyEmail } from "@/components/night/consent-sheet";
import { Card } from "@/components/ui/card";

/** The same versioned notice is visible before enrollment and on the introduction. */
export function DataUseNotice() {
  return (
    <Card
      as="section"
      tone="raised"
      padding="lg"
      aria-labelledby="research-data-use"
      className="mx-auto w-full max-w-3xl"
    >
      <h2 id="research-data-use" className="text-heading">
        How your data will be used
      </h2>
      <p className="text-small text-ink-muted mt-2">
        Saint Louis University · Sadino thesis · Ages 18+
      </p>
      <div className="mt-5 space-y-5">
        {CONSENT_NOTICE.map((paragraph, index) => (
          <p key={paragraph} className="text-small text-ink-muted">
            <strong className="text-ink font-semibold">{CONSENT_NOTICE_LABELS[index]}</strong>{" "}
            {renderTextWithStudyEmail(paragraph, "text-ink underline underline-offset-4")}
          </p>
        ))}
        <p className="text-small text-ink font-semibold">{CONSENT_AGREEMENT_LABEL}</p>
      </div>
    </Card>
  );
}
