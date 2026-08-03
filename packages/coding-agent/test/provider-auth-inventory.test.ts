import { afterEach, describe, expect, it } from "vitest";
import {
  providerAuthSpec,
  providerAuthDiscovery,
  providerAuthSpecs,
  registerProviderAuth,
  resetProviderAuthRegistry,
  type ProviderAuthSpec,
} from "../../../core/provider-auth.ts";
import { resolveIdentity } from "../../../core/provider-identity.ts";

describe("provider auth inventory", () => {
  afterEach(() => {
    resetProviderAuthRegistry();
  });

  it("retains an immutable snapshot of each validated declaration", () => {
    const scopes = ["openid"];
    const identity: Record<string, string> = { "User-Agent": "sypi/0.3.0" };
    const extraAuthParams: Record<string, string> = { audience: "example-api" };
    const extraTokenParams: Record<string, string> = { resource: "example-resource" };
    const mutableSpec = {
      provider: "example",
      name: "Example",
      clientId: "example-client",
      tokenUrl: "https://auth.example.test/token",
      scopes,
      identity,
      grant: {
        kind: "auth-code" as const,
        authorizeUrl: "https://auth.example.test/authorize",
        redirectUri: "http://127.0.0.1/callback",
        extraAuthParams,
        extraTokenParams,
      },
    };
    const spec: ProviderAuthSpec = mutableSpec;

    registerProviderAuth(spec);
    mutableSpec.name = "Mutated";
    mutableSpec.grant.authorizeUrl = "https://mutated.example.test/authorize";
    scopes.push("mutated");
    identity["User-Agent"] = "mutated-cli/9.0";
    extraAuthParams["audience"] = "mutated-api";
    extraTokenParams["resource"] = "mutated-resource";

    const stored = providerAuthSpec("example");
    if (stored === undefined || stored.grant.kind !== "auth-code") {
      throw new Error("provider auth inventory lost the registered declaration");
    }
    expect(stored.name).toBe("Example");
    expect(stored.scopes).toEqual(["openid"]);
    expect(resolveIdentity("example", stored.identity ?? {})).toEqual({
      "User-Agent": "sypi/0.3.0",
    });
    expect(stored.grant.authorizeUrl).toBe("https://auth.example.test/authorize");
    expect(stored.grant.extraAuthParams).toEqual({ audience: "example-api" });
    expect(stored.grant.extraTokenParams).toEqual({ resource: "example-resource" });
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen(stored.scopes)).toBe(true);
    expect(Object.isFrozen(stored.identity)).toBe(true);
    expect(Object.isFrozen(stored.grant)).toBe(true);
    expect(Object.isFrozen(stored.grant.extraAuthParams)).toBe(true);
    expect(Object.isFrozen(stored.grant.extraTokenParams)).toBe(true);
    expect(Object.isFrozen(providerAuthSpecs())).toBe(true);
  });

  it("publishes only credential-free facts for generic provider discovery", () => {
    registerProviderAuth(
      {
        provider: "example",
        name: "Example",
        clientId: "example-client",
        tokenUrl: "https://auth.example.test/token",
        identity: { "User-Agent": "sypi/0.3.0" },
        grant: { kind: "device-code", deviceAuthUrl: "https://auth.example.test/device" },
      },
      ["api-key", "enterprise", "api-key"],
    );

    const discovered = providerAuthDiscovery();
    expect(discovered).toEqual([
      {
        provider: "example",
        name: "Example",
        grant: "device-code",
        modes: ["oauth", "api-key", "enterprise"],
      },
    ]);
    expect(Object.isFrozen(discovered)).toBe(true);
    expect(Object.isFrozen(discovered[0])).toBe(true);
    expect(Object.isFrozen(discovered[0]?.modes)).toBe(true);
    expect("clientId" in (discovered[0] ?? {})).toBe(false);
    expect("identity" in (discovered[0] ?? {})).toBe(false);
  });
});
