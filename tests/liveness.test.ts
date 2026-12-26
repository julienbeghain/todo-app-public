import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "../src/app/health/live/route";

// The liveness route Fly's health check calls, as a function, like the /mcp endpoint (Seam 2). There is one machine,
// so an outage of Convex or WorkOS must not take it out of routing: the route reaches neither.

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the liveness route", () => {
  it("answers 200 with no settings and no network", async () => {
    const network = vi.fn(() => Promise.reject(new Error("no network")));
    vi.stubGlobal("fetch", network);
    for (const name of ["AUTH_ISSUER", "AUTH_JWKS", "AUTH_AUDIENCE", "OWNER_ID", "CONVEX_URL", "NEXT_PUBLIC_CONVEX_URL"]) vi.stubEnv(name, undefined);

    const response = await GET();

    expect(response.status).toBe(200);
    expect(network).not.toHaveBeenCalled();
  });
});
