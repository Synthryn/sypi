import { describe, expect, it, vi } from "vitest";
import { defaultSafeFetchIO } from "../src/utils/safe-fetch.ts";

/**
 * Pinning connects the socket itself, so `globalThis.fetch` is no longer the
 * seam a suite can mock to stay off the network - this module is. A suite that
 * needs to serve the response without a resolver replaces it here, the way it
 * would replace `node:dns/promises`, and the address checks above it are
 * untouched.
 */
vi.mock("../src/utils/safe-fetch-transport.ts", () => ({
  pinnedFetch: async (request: { url: URL; headers: Record<string, string> }) =>
    new Response(
      JSON.stringify({ seen: request.url.toString(), auth: request.headers["authorization"] }),
      {
        status: 200,
      },
    ),
  pinnedRequestOptions: () => ({}),
}));

describe("safe fetch network boundary", () => {
  it("routes the default boundary through the pinning transport, which a suite can replace", async () => {
    const io = await defaultSafeFetchIO();
    const response = await io.fetch("https://gateway.test/v1/config", {
      method: "GET",
      headers: { authorization: "Bearer secret-token" },
      redirect: "manual",
      pinnedAddresses: ["93.184.216.34"],
    });

    expect(await response.json()).toEqual({
      seen: "https://gateway.test/v1/config",
      auth: "Bearer secret-token",
    });
  });
});
