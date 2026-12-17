"use server";

import { headers } from "next/headers";

import { serverNowMs } from "@/lib/admin/clock";
import { RESEARCHER_REFUSAL_MESSAGE } from "@/lib/admin/guard";
import { resolveOriginKey } from "@/lib/admin/origin";
import { readAuthorizedResearcherSession } from "@/lib/admin/require-access";
import { verifySameOrigin } from "@/lib/admin/same-origin";
import {
  WITHDRAWAL_ORIGIN_REFUSAL_MESSAGE,
  runWithdrawalConfirm,
  runWithdrawalPreview,
  type WithdrawalConfirmActionOutcome,
  type WithdrawalPreviewOutcome,
} from "@/lib/admin/withdrawal-core";
import { getServerEnv } from "@/lib/env/server";
import { getOpsWebhookUrl } from "@/lib/ops/dispatch";
import type { OperationalSignal } from "@/lib/ops/monitoring";
import { safeRecordOperationalSignal } from "@/lib/ops/recorder";
import type { SignInAttemptsRepository, WithdrawalsRepository } from "@/lib/repositories";
import {
  createSignInAttemptsRepository,
  createSupabaseRepositories,
  createWithdrawalsRepository,
} from "@/lib/repositories/supabase";
import { isWriteIntentError, parseWriteIntent } from "@/lib/server/write-intake";
import {
  withdrawalConfirmInputSchema,
  withdrawalPreviewInputSchema,
  type WithdrawalConfirmInput,
  type WithdrawalPreviewInput,
} from "@/schemas/withdrawal";

/**
 * Researcher withdrawal Server Actions.
 *
 * Every action enforces fail-closed same-origin verification, an active authenticated
 * researcher session (hashed to SHA-256 lowercase hex server-side), strict schema parsing
 * before any privileged Supabase client is built, lookup throttling, and full admin
 * reauthentication before permanent deletion.
 */
export async function previewWithdrawalAction(raw: unknown): Promise<WithdrawalPreviewOutcome> {
  const jar = await headers();
  if (!verifySameOrigin((name) => jar.get(name))) {
    console.info("[sadino:researcher-withdrawal] action=preview outcome=origin_refused");
    return { status: "forbidden", message: WITHDRAWAL_ORIGIN_REFUSAL_MESSAGE };
  }

  const session = await readAuthorizedResearcherSession();
  if (!session.authorized) {
    console.info("[sadino:researcher-withdrawal] action=preview outcome=unauthorized");
    return { status: "unauthorized", message: RESEARCHER_REFUSAL_MESSAGE };
  }

  let input: WithdrawalPreviewInput;
  try {
    input = parseWriteIntent(withdrawalPreviewInputSchema, raw, {
      schemaName: "withdrawalPreviewInput",
    });
  } catch (cause) {
    if (isWriteIntentError(cause)) {
      return {
        status: "invalid_code",
        message: "Enter a valid 32-character hexadecimal reference code.",
      };
    }
    throw cause;
  }

  let attempts: SignInAttemptsRepository;
  let withdrawals: WithdrawalsRepository;
  try {
    attempts = createSignInAttemptsRepository();
    withdrawals = createWithdrawalsRepository();
  } catch {
    console.info("[sadino:researcher-withdrawal] action=preview outcome=persistence_unavailable");
    return {
      status: "unavailable",
      message: "Lookup is temporarily unavailable. Try again shortly.",
    };
  }

  const originKey = resolveOriginKey((name) => jar.get(name));
  return runWithdrawalPreview({
    normalizedCode: input.referenceCode,
    sessionDigest: session.sessionDigest,
    originKey,
    deps: {
      attempts,
      withdrawals,
      log: (line) => console.info(`[sadino:researcher-withdrawal] ${line}`),
    },
  });
}

export async function confirmWithdrawalAction(
  raw: unknown,
): Promise<WithdrawalConfirmActionOutcome> {
  const jar = await headers();
  if (!verifySameOrigin((name) => jar.get(name))) {
    console.info("[sadino:researcher-withdrawal] action=confirm outcome=origin_refused");
    return { status: "forbidden", message: WITHDRAWAL_ORIGIN_REFUSAL_MESSAGE };
  }

  const session = await readAuthorizedResearcherSession();
  if (!session.authorized) {
    console.info("[sadino:researcher-withdrawal] action=confirm outcome=unauthorized");
    return { status: "unauthorized", message: RESEARCHER_REFUSAL_MESSAGE };
  }

  let input: WithdrawalConfirmInput;
  try {
    input = parseWriteIntent(withdrawalConfirmInputSchema, raw, {
      schemaName: "withdrawalConfirmInput",
    });
  } catch (cause) {
    if (isWriteIntentError(cause)) {
      return {
        status: "invalid",
        message:
          "Confirmation details are incomplete. Look up the code again and enter your researcher access key.",
      };
    }
    throw cause;
  }

  let attempts: SignInAttemptsRepository;
  let withdrawals: WithdrawalsRepository;
  try {
    attempts = createSignInAttemptsRepository();
    withdrawals = createWithdrawalsRepository();
  } catch {
    console.info("[sadino:researcher-withdrawal] action=confirm outcome=persistence_unavailable");
    return {
      status: "unavailable",
      message: "Removal is temporarily unavailable. No change was made; try again shortly.",
    };
  }

  const originKey = resolveOriginKey((name) => jar.get(name));
  return runWithdrawalConfirm({
    input,
    sessionDigest: session.sessionDigest,
    adminEnv: {
      ...session.adminEnv,
      operatorSecrets: session.adminEnv.operatorSecrets.slice(session.ordinal - 1, session.ordinal),
    },
    originKey,
    deps: {
      attempts,
      withdrawals,
      nowMs: serverNowMs(),
      log: (line) => console.info(`[sadino:researcher-withdrawal] ${line}`),
      onReauthFailed: () => tryRecordOperationalSignal("researcher_signin_failed"),
    },
  });
}

async function tryRecordOperationalSignal(signal: OperationalSignal): Promise<void> {
  try {
    getServerEnv();
    const { operationalEvents } = createSupabaseRepositories();
    await safeRecordOperationalSignal(
      {
        events: operationalEvents,
        webhookUrl: getOpsWebhookUrl(),
        log: (message, error) => console.info(`[sadino:researcher-withdrawal] ${message}`, error),
      },
      signal,
    );
  } catch {
    // Absorbed: the recorder already logged, and withdrawal reauth already decided its answer.
  }
}
