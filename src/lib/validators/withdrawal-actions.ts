"use server";

import { headers } from "next/headers";

import { resolveOriginKey } from "@/lib/admin/origin";
import { ServerEnvError, getServerEnv } from "@/lib/env/server";
import { createWithdrawalReferenceRepository } from "@/lib/repositories/supabase";
import { hasRetiredAttemptProof } from "@/lib/security/public-attempt";
import { sharedPublicThrottle } from "@/lib/security/public-throttle";

import {
  runGetWithdrawalReference,
  type WithdrawalReferenceResult,
} from "./withdrawal-actions-core";

function logForOperator(message: string, error: unknown): void {
  console.error(`[sadino:withdrawal] ${message}`, error);
}

/**
 * Server Action retrieving the private 32-hex withdrawal reference for the
 * browser's current participation attempt via the service-only `withdrawal_reference` RPC.
 */
export async function getWithdrawalReferenceAction(
  raw: unknown,
): Promise<WithdrawalReferenceResult> {
  try {
    getServerEnv();
    if (hasRetiredAttemptProof(raw, "activeAttemptId")) {
      return { status: "not_available" };
    }
    const withdrawalReference = createWithdrawalReferenceRepository();
    const jar = await headers();
    return await runGetWithdrawalReference(
      raw,
      { withdrawalReference, ConfigurationFailure: ServerEnvError },
      {
        throttle: sharedPublicThrottle,
        originKey: resolveOriginKey((name) => jar.get(name)),
        log: (line) => console.info(`[sadino:abuse] ${line}`),
      },
    );
  } catch (error) {
    if (error instanceof ServerEnvError) {
      logForOperator("withdrawal reference requested with no database configured", error);
      return { status: "failed", reason: "not_configured" };
    }
    logForOperator("withdrawal reference lookup failed before reaching the service", error);
    return { status: "failed", reason: "persistence" };
  }
}
