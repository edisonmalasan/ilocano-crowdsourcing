import { notFound } from "next/navigation";

import { EntryReviewView } from "@/app/researcher/(protected)/entries/[id]/entry-review";
import { loadEntryReview } from "@/lib/admin/dashboard";
import { requireResearcherAccess } from "@/lib/admin/require-access";
import { createSupabaseRepositories } from "@/lib/repositories/supabase";

/**
 * Per-entry inspection for researchers.
 *
 * Check authorization before data access as well as in the layout: pages and layouts can render
 * in parallel. Only an authorized request may test whether an entry exists with `notFound()`.
 */
export default async function EntryReviewPage({ params }: { params: Promise<{ id: string }> }) {
  await requireResearcherAccess();
  const { id } = await params;
  const { datasetEntries, validators, validations } = createSupabaseRepositories();
  const review = await loadEntryReview({ entries: datasetEntries, validations, validators }, id);

  if (review === null) notFound();

  return (
    <main id="main" tabIndex={-1} className="mx-auto w-full max-w-3xl px-5 py-8 sm:px-8 sm:py-12">
      <h1 className="text-title mb-6">Entry review</h1>

      <EntryReviewView review={review} />
    </main>
  );
}
