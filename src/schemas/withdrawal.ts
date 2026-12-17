import { z } from "zod";

import { researcherSignInInputSchema } from "@/schemas/researcher";

/**
 * Participant reference codes and researcher withdrawal contracts.
 *
 * Codes are 32 lowercase hexadecimal characters (128 bits of server-generated entropy).
 * Researchers enter them from participant emails, which may display uppercase hex or
 * display hyphens between groups. Normalization converts valid inputs to the exact
 * 32-lowercase-hex canonical form before lookup.
 */

export const REFERENCE_CODE_HEX_LENGTH = 32;
export const MAX_REFERENCE_CODE_INPUT_LENGTH = 80;
export const MAX_WITHDRAWAL_TICKET_LENGTH = 256;

const CANONICAL_REFERENCE_CODE = /^[0-9a-f]{32}$/;
const REFERENCE_CODE_CHARACTERS = /^[0-9a-fA-F-]+$/;
const MALFORMED_HYPHENS = /^-|-$|--/;

/**
 * Normalizes a participant reference code to 32 lowercase hex characters, or returns `null`.
 *
 * Accepts uppercase hex and single display hyphens between character groups, plus optional
 * outer whitespace from copy-paste. Internal spaces, non-hex characters, empty strings, and
 * malformed hyphen placement are refused.
 */
export function normalizeReferenceCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_REFERENCE_CODE_INPUT_LENGTH) {
    return null;
  }
  if (!REFERENCE_CODE_CHARACTERS.test(trimmed) || MALFORMED_HYPHENS.test(trimmed)) {
    return null;
  }
  const normalized = trimmed.replace(/-/g, "").toLowerCase();
  return CANONICAL_REFERENCE_CODE.test(normalized) ? normalized : null;
}

export const withdrawalPreviewInputSchema = z.strictObject({
  referenceCode: z
    .string()
    .max(MAX_REFERENCE_CODE_INPUT_LENGTH, "Enter a valid 32-character reference code.")
    .transform((value, ctx) => {
      const normalized = normalizeReferenceCode(value);
      if (normalized === null) {
        ctx.addIssue({
          code: "custom",
          message: "Enter a valid 32-character hexadecimal reference code.",
        });
        return z.NEVER;
      }
      return normalized;
    }),
});

export type WithdrawalPreviewInput = z.infer<typeof withdrawalPreviewInputSchema>;

export const withdrawalConfirmInputSchema = z.strictObject({
  ticket: z
    .string()
    .min(1, "A preview ticket is required.")
    .max(MAX_WITHDRAWAL_TICKET_LENGTH, "The preview ticket is invalid."),
  credential: researcherSignInInputSchema.shape.credential,
});

export type WithdrawalConfirmInput = z.infer<typeof withdrawalConfirmInputSchema>;

export const withdrawalPreviewRecordSchema = z.strictObject({
  ticket: z.string().min(1).max(MAX_WITHDRAWAL_TICKET_LENGTH),
  batches: z.number().int().nonnegative(),
  answers: z.number().int().nonnegative(),
});

export type WithdrawalPreviewRecord = z.infer<typeof withdrawalPreviewRecordSchema>;

export const withdrawalConfirmOutcomeSchema = z.enum(["removed", "stale", "invalid"]);

export type WithdrawalConfirmOutcome = z.infer<typeof withdrawalConfirmOutcomeSchema>;
