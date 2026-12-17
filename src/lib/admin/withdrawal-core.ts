import "server-only";

import { createHash } from "node:crypto";

import type { ConfiguredAdminEnv } from "@/lib/admin/env";
import { researcherSignInRefusalMessage, runResearcherSignIn } from "@/lib/admin/signin-core";
import type { SignInAttemptsRepository, WithdrawalsRepository } from "@/lib/repositories";
import type { WithdrawalConfirmInput, WithdrawalPreviewRecord } from "@/schemas/withdrawal";

/** Maximum code lookups per origin in one throttle window before refusing without DB lookup. */
export const WITHDRAWAL_PREVIEW_MAX_ATTEMPTS = 30;
/** Five-minute fixed window for withdrawal lookup throttling. */
export const WITHDRAWAL_PREVIEW_WINDOW_SECONDS = 300;

const SHA256_LOWER_HEX = /^[0-9a-f]{64}$/;
const CANONICAL_CODE = /^[0-9a-f]{32}$/;

export const WITHDRAWAL_ORIGIN_REFUSAL_MESSAGE =
  "Request origin could not be verified. Reload this page and try again.";

export type WithdrawalPreviewOutcome =
  | { readonly status: "preview"; readonly preview: WithdrawalPreviewRecord }
  | { readonly status: "not_found"; readonly message: string }
  | { readonly status: "invalid_code"; readonly message: string }
  | { readonly status: "throttled"; readonly message: string }
  | { readonly status: "unavailable"; readonly message: string }
  | { readonly status: "unauthorized"; readonly message: string }
  | { readonly status: "forbidden"; readonly message: string };

export type WithdrawalConfirmActionOutcome =
  | { readonly status: "removed"; readonly message: string }
  | { readonly status: "stale"; readonly message: string }
  | { readonly status: "invalid"; readonly message: string }
  | { readonly status: "reauth_failed"; readonly message: string }
  | { readonly status: "unavailable"; readonly message: string }
  | { readonly status: "unauthorized"; readonly message: string }
  | { readonly status: "forbidden"; readonly message: string };

/**
 * Distinct origin throttle bucket for withdrawal preview lookups.
 *
 * Keyed with a `"wp:"` prefix and SHA-256 digest of `originKey` so it never collides with
 * sign-in failure counters cleared by `attempts.clear(originKey)`.
 */
export function buildWithdrawalPreviewThrottleKey(originKey: string): string {
  const digest = createHash("sha256").update(originKey, "utf8").digest("hex");
  return `wp:${digest}`;
}

export interface WithdrawalPreviewDeps {
  readonly attempts: Pick<SignInAttemptsRepository, "recordAttempt">;
  readonly withdrawals: Pick<WithdrawalsRepository, "preview">;
  readonly log?: (line: string) => void;
}

export async function runWithdrawalPreview(args: {
  readonly normalizedCode: string;
  readonly sessionDigest: string;
  readonly originKey: string;
  readonly deps: WithdrawalPreviewDeps;
}): Promise<WithdrawalPreviewOutcome> {
  const log = args.deps.log ?? (() => {});

  if (!CANONICAL_CODE.test(args.normalizedCode)) {
    return {
      status: "invalid_code",
      message: "Enter a valid 32-character hexadecimal reference code.",
    };
  }
  if (!SHA256_LOWER_HEX.test(args.sessionDigest)) {
    return {
      status: "unavailable",
      message: "Could not look up that reference code. Try again shortly.",
    };
  }

  let count: number;
  try {
    count = await args.deps.attempts.recordAttempt(
      buildWithdrawalPreviewThrottleKey(args.originKey),
      WITHDRAWAL_PREVIEW_WINDOW_SECONDS,
    );
  } catch {
    log("action=preview outcome=throttle_unavailable");
    return {
      status: "unavailable",
      message: "Lookup is temporarily unavailable. Try again shortly.",
    };
  }

  if (count > WITHDRAWAL_PREVIEW_MAX_ATTEMPTS) {
    log("action=preview outcome=throttled");
    return {
      status: "throttled",
      message: "Too many code lookups in a short time. Wait a few minutes before trying again.",
    };
  }

  try {
    const preview = await args.deps.withdrawals.preview(args.normalizedCode, args.sessionDigest);
    if (preview === null) {
      log("action=preview outcome=not_found");
      return {
        status: "not_found",
        message: "No active attempt matched that reference code.",
      };
    }
    log("action=preview outcome=found");
    return { status: "preview", preview };
  } catch {
    log("action=preview outcome=persistence_failed");
    return {
      status: "unavailable",
      message: "Could not look up that reference code. Try again shortly.",
    };
  }
}

export interface WithdrawalConfirmDeps {
  readonly attempts: SignInAttemptsRepository;
  readonly withdrawals: Pick<WithdrawalsRepository, "confirm">;
  readonly nowMs: number;
  readonly log?: (line: string) => void;
  readonly onReauthFailed?: () => Promise<void>;
}

export async function runWithdrawalConfirm(args: {
  readonly input: WithdrawalConfirmInput;
  readonly sessionDigest: string;
  readonly adminEnv: ConfiguredAdminEnv;
  readonly originKey: string;
  readonly deps: WithdrawalConfirmDeps;
}): Promise<WithdrawalConfirmActionOutcome> {
  const log = args.deps.log ?? (() => {});

  if (!SHA256_LOWER_HEX.test(args.sessionDigest)) {
    return {
      status: "unavailable",
      message: "Could not complete removal right now. No partial change was made.",
    };
  }

  const reauth = await runResearcherSignIn({
    presented: args.input.credential,
    adminEnv: args.adminEnv,
    originKey: args.originKey,
    deps: {
      attempts: args.deps.attempts,
      nowMs: args.deps.nowMs,
      log: (line) => log(`reauth ${line}`),
    },
  });

  if (reauth.status === "refused") {
    await args.deps.onReauthFailed?.();
    log("action=confirm outcome=reauth_failed");
    return {
      status: "reauth_failed",
      message: researcherSignInRefusalMessage(),
    };
  }

  try {
    const outcome = await args.deps.withdrawals.confirm(args.input.ticket, args.sessionDigest);
    log(`action=confirm outcome=${outcome}`);

    if (outcome === "removed") {
      return {
        status: "removed",
        message:
          "The attempt and its responses have been permanently removed from the active study database.",
      };
    }
    if (outcome === "stale") {
      return {
        status: "stale",
        message:
          "The affected counts changed since this preview was created. Look up the code again to review updated counts before confirming.",
      };
    }
    return {
      status: "invalid",
      message:
        "This confirmation ticket is expired, already used, or no longer valid for your session. Look up the code again.",
    };
  } catch {
    log("action=confirm outcome=persistence_failed");
    return {
      status: "unavailable",
      message:
        "Could not complete removal right now. No partial change was made; verify your connection or run a new lookup.",
    };
  }
}
