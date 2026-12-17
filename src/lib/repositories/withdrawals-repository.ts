import type { WithdrawalConfirmOutcome, WithdrawalPreviewRecord } from "@/schemas/withdrawal";

/**
 * Persistence seam for researcher-executed participant withdrawals.
 *
 * All lookups and removals execute through dedicated service-only database RPCs that
 * bind a short-lived, single-use confirmation ticket to the authenticated session digest
 * and affected counts, and serialize against concurrent batch writes and allocations.
 */
export interface WithdrawalsRepository {
  /**
   * Looks up a normalized 32-lowercase-hex reference code and returns a session-bound
   * preview `{ ticket, batches, answers }`, or `null` when no active attempt matches.
   */
  preview(normalizedCode: string, sessionDigest: string): Promise<WithdrawalPreviewRecord | null>;

  /**
   * Confirms permanent removal for `ticket` bound to `sessionDigest`.
   * Returns `"removed"`, `"stale"`, or `"invalid"`.
   */
  confirm(ticket: string, sessionDigest: string): Promise<WithdrawalConfirmOutcome>;
}
