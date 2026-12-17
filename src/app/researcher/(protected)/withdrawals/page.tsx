import { SignOutButton } from "@/app/researcher/sign-out-button";
import { WithdrawalWorkflow } from "@/app/researcher/(protected)/withdrawals/withdrawal-workflow";
import { requireResearcherAccess } from "@/lib/admin/require-access";

/**
 * Protected researcher withdrawal workflow (`/researcher/withdrawals`).
 *
 * Authorization is verified here as well as in the `(protected)` layout because Next.js
 * can render pages and layouts in parallel. All lookups and deletions execute through
 * server-only actions in `@/lib/admin/withdrawal-actions`.
 */
export default async function ResearcherWithdrawalsPage() {
  await requireResearcherAccess();

  return (
    <main id="main" className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-title">Withdrawal requests</h1>
        <SignOutButton />
      </div>

      <WithdrawalWorkflow />
    </main>
  );
}
