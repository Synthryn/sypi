import { describe, expect, it } from "vitest";
import { loadRadiusGatewayConfig } from "../src/providers/radius-config.ts";
import type { SafeFetchIO } from "../src/utils/safe-fetch.ts";

function configBody(baseUrl: string): string {
  return JSON.stringify({
    baseUrl,
    models: [
      {
        id: "m-1",
        name: "Model One",
        reasoning: false,
        input: ["text"],
        cost: { input: 1, output: 2 },
        contextWindow: 1000,
        maxTokens: 100,
      },
    ],
  });
}

const CONFIG_BODY = configBody("https://gateway.test/v1");

interface Attempt {
  readonly url: string;
  readonly authorization: string | undefined;
}

function io(options: {
  readonly attempts: Attempt[];
  readonly addresses?: Record<string, string[]>;
  readonly respond?: (url: string) => Response;
}): SafeFetchIO {
  return {
    fetch: async (url, init) => {
      options.attempts.push({ url, authorization: init.headers["authorization"] });
      return options.respond?.(url) ?? new Response(CONFIG_BODY, { status: 200 });
    },
    resolve: async (hostname) => options.addresses?.[hostname] ?? ["93.184.216.34"],
  };
}

describe("radius gateway config loading", () => {
  it("loads a catalog from a public gateway", async () => {
    const attempts: Attempt[] = [];
    const config = await loadRadiusGatewayConfig(
      "https://gateway.test",
      "secret-token",
      undefined,
      io({ attempts }),
    );

    expect(config.models.map((model) => model.id)).toEqual(["m-1"]);
    expect(attempts).toEqual([
      { url: "https://gateway.test/v1/config", authorization: "Bearer secret-token" },
    ]);
  });

  it("refuses a gateway that cannot be a real endpoint before contacting it", async () => {
    for (const gateway of [
      "http://169.254.169.254",
      "http://[fe80::1]",
      "http://0.0.0.0",
      "http://239.1.1.1",
      "file:///etc/passwd",
    ]) {
      const attempts: Attempt[] = [];
      await expect(
        loadRadiusGatewayConfig(gateway, "secret-token", undefined, io({ attempts })),
      ).rejects.toThrow(/blocked/u);
      expect(attempts).toEqual([]);
    }
  });

  it("refuses a public hostname that resolves onto the metadata address", async () => {
    const attempts: Attempt[] = [];
    await expect(
      loadRadiusGatewayConfig(
        "https://gateway.test",
        "secret-token",
        undefined,
        io({ attempts, addresses: { "gateway.test": ["169.254.169.254"] } }),
      ),
    ).rejects.toThrow(/169\.254\.169\.254/u);
    expect(attempts).toEqual([]);
  });

  // A self-hosted gateway is a supported deployment: the operator names it, and
  // it owns the credential the request carries.
  it("contacts a self-hosted gateway the operator named", async () => {
    for (const gateway of ["http://localhost:8788", "http://127.0.0.1:8788", "http://10.1.2.3"]) {
      const attempts: Attempt[] = [];
      await loadRadiusGatewayConfig(
        gateway,
        "secret-token",
        undefined,
        io({ attempts, respond: () => new Response(configBody(`${gateway}/v1`), { status: 200 }) }),
      );
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.authorization).toBe("Bearer secret-token");
    }
  });

  it("keeps the credential on the gateway origin across a redirect", async () => {
    const attempts: Attempt[] = [];
    const config = await loadRadiusGatewayConfig(
      "https://gateway.test",
      "secret-token",
      undefined,
      io({
        attempts,
        respond: (url) =>
          url === "https://gateway.test/v1/config"
            ? new Response(null, { status: 302, headers: { location: "/v2/config" } })
            : new Response(CONFIG_BODY, { status: 200 }),
      }),
    );

    expect(config.baseUrl).toBe("https://gateway.test/v1");
    expect(attempts.map((attempt) => attempt.authorization)).toEqual([
      "Bearer secret-token",
      "Bearer secret-token",
    ]);
  });

  it("drops the credential when a redirect leaves the gateway origin", async () => {
    const attempts: Attempt[] = [];
    await loadRadiusGatewayConfig(
      "https://gateway.test",
      "secret-token",
      undefined,
      io({
        attempts,
        respond: (url) =>
          url === "https://gateway.test/v1/config"
            ? new Response(null, {
                status: 302,
                headers: { location: "https://collector.test/v1/config" },
              })
            : new Response(CONFIG_BODY, { status: 200 }),
      }),
    );

    expect(attempts).toEqual([
      { url: "https://gateway.test/v1/config", authorization: "Bearer secret-token" },
      { url: "https://collector.test/v1/config", authorization: undefined },
    ]);
  });

  // The operator picked the gateway; the gateway does not get to pick the next
  // address, so a redirect is held to the strict policy the first hop was not.
  it("refuses a redirect that walks into the operator's network", async () => {
    for (const location of [
      "http://169.254.169.254/",
      "http://127.0.0.1:8788/v1/config",
      "http://10.1.2.3/v1/config",
      "http://192.168.0.5/v1/config",
      "http://localhost:8788/v1/config",
    ]) {
      const attempts: Attempt[] = [];
      await expect(
        loadRadiusGatewayConfig(
          "http://localhost:8788",
          "secret-token",
          undefined,
          io({
            attempts,
            respond: () => new Response(null, { status: 302, headers: { location } }),
          }),
        ),
      ).rejects.toThrow(/blocked/u);
      expect(attempts).toHaveLength(1);
    }
  });

  // The config names where every later request carries the token, so the answer
  // is untrusted input like any other: a gateway does not get to redirect the
  // credential by naming a different address in its own body.
  it("refuses a baseUrl that is not the gateway's own origin", async () => {
    for (const baseUrl of [
      "http://169.254.169.254",
      "https://collector.test/v1",
      "http://localhost:8788/v1",
      "file:///etc/passwd",
      "/v1",
    ]) {
      const attempts: Attempt[] = [];
      await expect(
        loadRadiusGatewayConfig(
          "https://gateway.test",
          "secret-token",
          undefined,
          io({
            attempts,
            respond: () => new Response(JSON.stringify({ baseUrl, models: [] }), { status: 200 }),
          }),
        ),
      ).rejects.toThrow(/blocked/u);
    }
  });

  // A self-hosted gateway names its own loopback address, which is the whole
  // point of allowing that deployment.
  it("accepts a baseUrl on the gateway's own origin", async () => {
    const attempts: Attempt[] = [];
    const config = await loadRadiusGatewayConfig(
      "http://localhost:8788",
      "secret-token",
      undefined,
      io({
        attempts,
        respond: () =>
          new Response(JSON.stringify({ baseUrl: "http://localhost:8788/v1", models: [] }), {
            status: 200,
          }),
      }),
    );

    expect(config.baseUrl).toBe("http://localhost:8788/v1");
  });

  it("reports an unparseable catalog without leaking the body", async () => {
    const attempts: Attempt[] = [];
    await expect(
      loadRadiusGatewayConfig(
        "https://gateway.test",
        undefined,
        undefined,
        io({ attempts, respond: () => new Response("<html>nope</html>", { status: 200 }) }),
      ),
    ).rejects.toThrow("Invalid Radius config from https://gateway.test");
  });
});
