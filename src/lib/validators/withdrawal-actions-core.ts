import { z } from "zod";

import {
  digestPublicSecurityComponent,
  formatPublicSecurityDiagnostic,
} from "@/lib/abuse/public-security-diagnostic";
import { isRepositoryError, type WithdrawalReferenceRepository } from "@/lib/repositories";
import { hasRetiredAttemptProof } from "@/lib/security/public-attempt";
import { isWriteIntentError, parseWriteIntent } from "@/lib/server/write-intake";
import { anonymousValidatorIdMintSchema } from "@/schemas/validator";

import type { PublicThrottle } from "./public-throttle";

const withdrawalReferenceIntentSchema = z.strictObject({
  activeAttemptId: anonymousValidatorIdMintSchema,
});

export type WithdrawalReferenceFailureReason =
  "invalid" | "not_configured" | "persistence" | "throttled";

export type WithdrawalReferenceResult =
  | { readonly status: "ready"; readonly referenceCode: string }
  | { readonly status: "not_available" }
  | { readonly status: "failed"; readonly reason: WithdrawalReferenceFailureReason };

export interface WithdrawalReferenceActionDependencies {
  readonly withdrawalReference: WithdrawalReferenceRepository;
  readonly ConfigurationFailure: new (...args: never[]) => Error;
}

export interface WithdrawalReferenceThrottleContext {
  readonly throttle: PublicThrottle;
  readonly originKey: string;
  readonly log?: (line: string) => void;
}

/**
 * Resolves the private withdrawal reference code for a verified active attempt.
 *
 * Only minted 128-bit attempt credentials (`VAL_` + 32 hex) are accepted as proof;
 * legacy 8-hex attempt IDs are retired and return `not_available` without hitting storage.
 * Raw attempt identifiers and reference codes never enter logs or errors.
 */
export async function runGetWithdrawalReference(
  raw: unknown,
  deps: WithdrawalReferenceActionDependencies,
  throttleContext?: WithdrawalReferenceThrottleContext,
): Promise<WithdrawalReferenceResult> {
  if (hasRetiredAttemptProof(raw, "activeAttemptId")) {
    return { status: "not_available" };
  }

  let intent: z.output<typeof withdrawalReferenceIntentSchema>;
  try {
    intent = parseWriteIntent(withdrawalReferenceIntentSchema, raw, {
      schemaName: "withdrawalReferenceIntent",
    });
  } catch (error) {
    if (isWriteIntentError(error)) return { status: "failed", reason: "invalid" };
    throw error;
  }

  if (throttleContext !== undefined) {
    const allowed = await throttleContext.throttle.check(
      "resume",
      throttleContext.originKey,
      intent.activeAttemptId,
    );
    if (!allowed) {
      const log = throttleContext.log ?? ((): void => {});
      log(
        formatPublicSecurityDiagnostic({
          action: "resume",
          reason: "throttled",
          originDigest: digestPublicSecurityComponent(throttleContext.originKey),
          actorDigest: digestPublicSecurityComponent(intent.activeAttemptId),
        }),
      );
      return { status: "failed", reason: "throttled" };
    }
  }

  try {
    const referenceCode = await deps.withdrawalReference.getForValidator(intent.activeAttemptId);
    if (referenceCode === null) return { status: "not_available" };
    return { status: "ready", referenceCode };
  } catch (error) {
    if (error instanceof deps.ConfigurationFailure) {
      return { status: "failed", reason: "not_configured" };
    }
    if (isRepositoryError(error)) return { status: "failed", reason: "persistence" };
    throw error;
  }
}
