import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSafeFetchRouteTable,
  defaultSafeFetchIO,
  safeFetchText,
} from "../src/utils/safe-fetch.ts";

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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("safe fetch network boundary", () => {
  it("serves declared routes and records guarded requests without DNS or ambient fetch", async () => {
    const ambientFetch = vi.fn<typeof globalThis.fetch>(async () => {
      throw new Error("ambient fetch must not be called");
    });
    vi.stubGlobal("fetch", ambientFetch);
    const network = createSafeFetchRouteTable([
      {
        url: "https://gateway.test/v1/config",
        respond: (request) =>
          new Response(JSON.stringify({ authorization: request.init.headers.authorization }), {
            status: 200,
          }),
      },
    ]);

    const result = await safeFetchText(
      {
        url: "https://gateway.test/v1/config",
        headers: { authorization: "Bearer credentialless-test-token" },
      },
      network.io,
    );

    expect(result).toMatchObject({
      ok: true,
      text: '{"authorization":"Bearer credentialless-test-token"}',
    });
    expect(network.requests).toEqual([
      {
        url: "https://gateway.test/v1/config",
        init: {
          method: "GET",
          headers: { authorization: "Bearer credentialless-test-token" },
          redirect: "manual",
          pinnedAddresses: [],
        },
      },
    ]);
    expect(ambientFetch).not.toHaveBeenCalled();
  });

  it("rejects and records every unregistered destination", async () => {
    const network = createSafeFetchRouteTable([]);

    await expect(
      safeFetchText({ url: "https://unregistered.test/v1/config", headers: {} }, network.io),
    ).rejects.toThrow(
      "unregistered safe fetch destination: GET https://unregistered.test/v1/config",
    );
    expect(network.requests).toHaveLength(1);
  });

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
