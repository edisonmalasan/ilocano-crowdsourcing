import "server-only";

import { RepositoryError, type WithdrawalReferenceRepository } from "@/lib/repositories";
import type { AnonymousValidatorId } from "@/schemas/validator";

import type { SupabaseClientLike } from "./client";
import { awaitQuery, expectNoError } from "./rows";

const WITHDRAWAL_REFERENCE_PATTERN = /^[0-9a-f]{32}$/;
const OPERATION = "validators.withdrawalReference" as const;

/**
 * Calls the service-role `withdrawal_reference(p_validator_id text)` RPC and
 * validates that the database returned either `null` or 32 lowercase hex characters.
 */
export class SupabaseWithdrawalReferenceRepository implements WithdrawalReferenceRepository {
  constructor(private readonly client: SupabaseClientLike) {}

  async getForValidator(validatorId: AnonymousValidatorId): Promise<string | null> {
    const result = await awaitQuery(OPERATION, OPERATION, () =>
      this.client.rpc("withdrawal_reference", { p_validator_id: validatorId }),
    );
    expectNoError(result, OPERATION, OPERATION);
    if (result.data === null) return null;
    if (typeof result.data === "string" && WITHDRAWAL_REFERENCE_PATTERN.test(result.data)) {
      return result.data;
    }
    throw new RepositoryError(
      OPERATION,
      "The withdrawal reference lookup returned an unrecognized value.",
      { detail: "unrecognized withdrawal reference shape" },
    );
  }
}
