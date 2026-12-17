import "server-only";

import {
  RepositoryError,
  type RepositoryOperation,
  type WithdrawalsRepository,
} from "@/lib/repositories";
import {
  withdrawalConfirmOutcomeSchema,
  withdrawalPreviewRecordSchema,
  type WithdrawalConfirmOutcome,
  type WithdrawalPreviewRecord,
} from "@/schemas/withdrawal";

import type { PostgrestErrorLike, SupabaseClientLike, SupabaseRpcResultLike } from "./client";
import { WITHDRAWALS_OPERATIONS as OPS } from "./operations";
import { awaitQuery, describePostgrestError } from "./rows";

export const PREVIEW_WITHDRAWAL_FUNCTION = "preview_withdrawal";
export const CONFIRM_WITHDRAWAL_FUNCTION = "confirm_withdrawal";

const CODE_ARGUMENT = "p_code";
const TICKET_ARGUMENT = "p_ticket";
const SESSION_DIGEST_ARGUMENT = "p_session_digest";

/**
 * Supabase-backed researcher withdrawal repository.
 *
 * Calls service-only database RPCs `preview_withdrawal` and `confirm_withdrawal`.
 * Never logs or includes reference codes, tickets, or session digests in errors.
 */
export class SupabaseWithdrawalsRepository implements WithdrawalsRepository {
  private readonly client: SupabaseClientLike;

  constructor(client: SupabaseClientLike) {
    this.client = client;
  }

  async preview(
    normalizedCode: string,
    sessionDigest: string,
  ): Promise<WithdrawalPreviewRecord | null> {
    const result = await this.call(
      OPS.preview,
      "withdrawals.preview",
      PREVIEW_WITHDRAWAL_FUNCTION,
      {
        [CODE_ARGUMENT]: normalizedCode,
        [SESSION_DIGEST_ARGUMENT]: sessionDigest,
      },
    );

    if (result.data === null) {
      return null;
    }

    const parsed = withdrawalPreviewRecordSchema.safeParse(result.data);
    if (!parsed.success) {
      throw new RepositoryError(
        OPS.preview,
        `${PREVIEW_WITHDRAWAL_FUNCTION}() returned an unexpected preview payload.`,
        { detail: "unexpected preview_withdrawal return shape" },
      );
    }

    return parsed.data;
  }

  async confirm(ticket: string, sessionDigest: string): Promise<WithdrawalConfirmOutcome> {
    const result = await this.call(
      OPS.confirm,
      "withdrawals.confirm",
      CONFIRM_WITHDRAWAL_FUNCTION,
      {
        [TICKET_ARGUMENT]: ticket,
        [SESSION_DIGEST_ARGUMENT]: sessionDigest,
      },
    );

    const parsed = withdrawalConfirmOutcomeSchema.safeParse(result.data);
    if (!parsed.success) {
      throw new RepositoryError(
        OPS.confirm,
        `${CONFIRM_WITHDRAWAL_FUNCTION}() returned an unexpected confirmation outcome.`,
        { detail: "unexpected confirm_withdrawal return shape" },
      );
    }

    return parsed.data;
  }

  private async call(
    operation: RepositoryOperation,
    context: string,
    fn: string,
    args: Record<string, unknown>,
  ): Promise<SupabaseRpcResultLike> {
    const result = await awaitQuery(operation, context, () => this.client.rpc(fn, args));
    if (result.error !== null) {
      throw new RepositoryError(
        operation,
        `${context} failed: Postgres rejected ${fn}(). The original error is on \`cause\`.`,
        { cause: result.error, detail: describePostgrestError(result.error as PostgrestErrorLike) },
      );
    }
    return result;
  }
}
