import "server-only";

import type { HeaderReader } from "@/lib/admin/origin";

const DISALLOWED_HOST_CHARS = /[\s/@\\]/;

/**
 * Fail-closed same-origin verification for state-changing researcher actions.
 *
 * Requires an explicit `Origin` header matching the server host (and forwarded protocol when
 * provided) and refuses non-`same-origin` `Sec-Fetch-Site` headers. Missing, `"null"`, or
 * malformed headers always fail closed.
 */
export function verifySameOrigin(get: HeaderReader): boolean {
  const secFetchSite = trimNonEmpty(get("sec-fetch-site"));
  if (secFetchSite !== null && secFetchSite.toLowerCase() !== "same-origin") {
    return false;
  }

  const rawOrigin = trimNonEmpty(get("origin"));
  if (rawOrigin === null || rawOrigin.toLowerCase() === "null") {
    return false;
  }

  let originUrl: URL;
  try {
    originUrl = new URL(rawOrigin);
  } catch {
    return false;
  }

  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
    return false;
  }
  if (originUrl.username !== "" || originUrl.password !== "") {
    return false;
  }
  if (originUrl.origin !== rawOrigin) {
    return false;
  }

  const expectedHost = firstEntry(get("x-forwarded-host")) ?? firstEntry(get("host"));
  if (expectedHost === null || DISALLOWED_HOST_CHARS.test(expectedHost)) {
    return false;
  }

  let expectedUrl: URL;
  try {
    expectedUrl = new URL(`${originUrl.protocol}//${expectedHost}`);
  } catch {
    return false;
  }

  if (originUrl.host.toLowerCase() !== expectedUrl.host.toLowerCase()) {
    return false;
  }

  const expectedProto = firstEntry(get("x-forwarded-proto"))?.toLowerCase() ?? null;
  if (expectedProto !== null) {
    if (expectedProto !== "http" && expectedProto !== "https") {
      return false;
    }
    if (originUrl.protocol !== `${expectedProto}:`) {
      return false;
    }
  }

  return true;
}

function trimNonEmpty(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

function firstEntry(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const first = raw.split(",")[0]?.trim();
  return first === undefined || first === "" ? null : first;
}
