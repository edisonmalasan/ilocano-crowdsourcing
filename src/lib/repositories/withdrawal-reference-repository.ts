import type { AnonymousValidatorId } from "@/schemas/validator";

/**
 * Service-only lookup of the private 32-lowercase-hex withdrawal reference for a
 * saved participation attempt, or `null` when no reference is available yet.
 */
export interface WithdrawalReferenceRepository {
  getForValidator(validatorId: AnonymousValidatorId): Promise<string | null>;
}
