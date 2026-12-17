import "server-only";

import { createHash } from "node:crypto";
import { forbidden } from "next/navigation";

import { serverNowMs } from "@/lib/admin/clock";
import { readResearcherSessionCookie } from "@/lib/admin/cookie";
import { getAdminEnv, type ConfiguredAdminEnv } from "@/lib/admin/env";
import { resolveResearcherAccess } from "@/lib/admin/guard";

/** Computes the lowercase SHA-256 hex digest of an authenticated session cookie. */
export function computeSessionDigest(cookieValue: string): string {
  return createHash("sha256").update(cookieValue, "utf8").digest("hex");
}

export type AuthorizedResearcherSession =
  | {
      readonly authorized: true;
      readonly ordinal: number;
      readonly sessionDigest: string;
      readonly adminEnv: ConfiguredAdminEnv;
    }
  | { readonly authorized: false };

/**
 * Verifies the current researcher session without throwing `forbidden()`, returning the
 * SHA-256 lowercase hex digest of the authenticated cookie for server-side binding.
 */
export async function readAuthorizedResearcherSession(): Promise<AuthorizedResearcherSession> {
  const presented = await readResearcherSessionCookie();
  const adminEnv = getAdminEnv();
  const access = resolveResearcherAccess({
    presented,
    adminEnv,
    nowMs: serverNowMs(),
  });
  if (access.status === "refused" || presented === null || adminEnv === null) {
    return { authorized: false };
  }
  return {
    authorized: true,
    ordinal: access.ordinal,
    sessionDigest: computeSessionDigest(presented),
    adminEnv,
  };
}

/** Check at the data boundary too: Next.js can render pages and layouts in parallel. */
export async function requireResearcherAccess(): Promise<void> {
  const session = await readAuthorizedResearcherSession();
  if (!session.authorized) forbidden();
}
