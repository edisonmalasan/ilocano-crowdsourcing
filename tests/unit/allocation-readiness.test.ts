import { expect, it, vi } from "vitest";
// Operator scripts intentionally run without the Next server-only loader.
import { checkAllocationReadiness } from "../../scripts/check-allocation-readiness.mjs";
it("blocks a production build when PostgREST cannot serve the expected schema", async () => {
  const request = vi.fn().mockResolvedValue(new Response("{}", { status: 404 }));
  await expect(
    checkAllocationReadiness(
      {
        VERCEL_ENV: "production",
        SUPABASE_URL: "https://fixture.invalid",
        SUPABASE_SERVICE_ROLE_KEY: "fixture",
      },
      request,
    ),
  ).rejects.toThrow(/schema is not ready/);
});
it("skips CI and preview builds without production credentials", async () => {
  const request = vi.fn();
  expect(await checkAllocationReadiness({}, request)).toEqual({ skipped: true });
  expect(request).not.toHaveBeenCalled();
});
it("requires the exact readiness contract", async () => {
  const request = vi.fn().mockResolvedValue(new Response(JSON.stringify("sadino-consent-v5")));
  expect(
    await checkAllocationReadiness(
      {
        VERCEL_ENV: "production",
        SUPABASE_URL: "https://fixture.invalid",
        SUPABASE_SERVICE_ROLE_KEY: "fixture",
      },
      request,
    ),
  ).toEqual({ skipped: false });
  expect(request.mock.calls[0][0]).toBe("https://fixture.invalid/rest/v1/rpc/consent_readiness_v5");
});
it("refuses the previous v4 readiness contract", async () => {
  const request = vi.fn().mockResolvedValue(new Response(JSON.stringify("sadino-consent-v4")));
  await expect(
    checkAllocationReadiness(
      {
        VERCEL_ENV: "production",
        SUPABASE_URL: "https://fixture.invalid",
        SUPABASE_SERVICE_ROLE_KEY: "fixture",
      },
      request,
    ),
  ).rejects.toThrow(/schema is not ready/);
});
it("refuses the previous withdrawal-only release contract", async () => {
  const request = vi.fn().mockResolvedValue(new Response(JSON.stringify("sadino-withdrawal-v1")));
  await expect(
    checkAllocationReadiness(
      {
        VERCEL_ENV: "production",
        SUPABASE_URL: "https://fixture.invalid",
        SUPABASE_SERVICE_ROLE_KEY: "fixture",
      },
      request,
    ),
  ).rejects.toThrow(/schema is not ready/);
});
