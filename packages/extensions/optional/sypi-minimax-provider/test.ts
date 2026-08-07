import type { ExtensionContext, ProviderAuthHost } from "@synthryn/sypi-coding-agent/extension-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import minimaxProvider, { MINIMAX_PROVIDER } from "./index.js";

let harness: Harness;

beforeEach(() => {
  harness = createHarness();
});

afterEach(() => {
  harness.cleanup();
});

function contextWithProviderAuth(providerAuth: ProviderAuthHost): ExtensionContext {
  return { ...harness.ctx, providerAuth } as unknown as ExtensionContext;
}

describe("sypi-minimax-provider", () => {
  it("uses only host-owned credential-free provider authentication", async () => {
    const requests: unknown[] = [];
    const providerAuth: ProviderAuthHost = async (request) => {
      requests.push(request);
      if (request.op === "status") {
        return { op: "status", status: { provider: MINIMAX_PROVIDER, configured: false } };
      }
      if (request.op === "authenticate") {
        return {
          op: "authenticate",
          status: { provider: MINIMAX_PROVIDER, configured: true, method: "api-key" },
        };
      }
      if (request.op === "remove") {
        return { op: "remove", status: { provider: MINIMAX_PROVIDER, configured: false } };
      }
      return { op: "catalog", providers: [] };
    };
    await harness.load(minimaxProvider);
    const command = harness.commands.get("minimax");
    if (command === undefined) throw new Error("minimax command was not registered");

    await command.handler("status", contextWithProviderAuth(providerAuth));
    await command.handler("login", contextWithProviderAuth(providerAuth));
    await command.handler("logout", contextWithProviderAuth(providerAuth));

    expect(requests).toEqual([
      { op: "status", provider: MINIMAX_PROVIDER },
      { op: "authenticate", provider: MINIMAX_PROVIDER },
      { op: "remove", provider: MINIMAX_PROVIDER },
    ]);
    expect(JSON.stringify(requests)).not.toContain("credential");
    expect(JSON.stringify(harness.notifications)).not.toContain("secret");
  });

  it("keeps malformed commands local and has no checkout coupling", async () => {
    await harness.load(minimaxProvider);
    await harness.runCommand("minimax", "unexpected");
    expect(harness.notifications).toContainEqual({
      message: "provider:minimax use /minimax [status|login|logout]",
      level: "info",
    });
  });
});
