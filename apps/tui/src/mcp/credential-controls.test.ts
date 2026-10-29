import { expect, it } from "vitest";
import {
  credentialAction,
  mcpConnectionFailure,
  mcpCredentialFailure,
  supportsBearerToken,
} from "./credential-controls.ts";

const https = { kind: "remote" as const, url: "https://example.invalid/mcp" };
const rpc = (message: string, code = -32010) => Object.assign(new Error(message), { code });

it("HTTPS tokens can be set, replaced or explicitly removed without changing settings", () => {
  expect(supportsBearerToken(https)).toBe(true);
  expect(credentialAction(https, true, false)).toBe("set");
  expect(credentialAction(https, false, false)).toBe("none");
  expect(credentialAction(https, false, true)).toBe("clear");
  expect(credentialAction(https, true, true)).toBe("clear");
  expect(https).toEqual({ kind: "remote", url: "https://example.invalid/mcp" });
  for (const transport of [
    undefined,
    { kind: "remote" as const, url: "http://127.0.0.1/mcp" },
    { kind: "stdio" as const, command: "/server", argv: [] },
  ]) {
    expect(supportsBearerToken(transport)).toBe(false);
    expect(credentialAction(transport, true, false)).toBe("none");
    expect(credentialAction(transport, false, true)).toBe("none");
  }
});

it("RPC authentication and TLS failures are explicit without reflecting arbitrary diagnostics", () => {
  expect(mcpConnectionFailure(rpc("MCP HTTP authentication failed (401)"))).toContain(
    "Authentication failed (401)",
  );
  expect(mcpConnectionFailure(rpc("MCP HTTP authentication failed (403)"))).toContain(
    "Authentication failed (403)",
  );
  expect(mcpConnectionFailure(rpc("MCP HTTPS TLS verification failed"))).toContain(
    "TLS verification failed",
  );
  const fallback = "Connection unavailable · Refresh to reconcile; no automatic retry";
  expect(mcpConnectionFailure(rpc("Bearer synthetic-secret"))).toBe(fallback);
  expect(mcpConnectionFailure(rpc("MCP HTTP authentication failed (401)", -1))).toBe(fallback);
  expect(mcpConnectionFailure(new Error("synthetic-secret"))).toBe(fallback);
  expect(mcpConnectionFailure("synthetic-secret")).toBe(fallback);
});

it("stale-origin refusal tells the user to review the destination without echoing diagnostics", () => {
  expect(
    mcpCredentialFailure(rpc("MCP server origin changed; refresh before setting a token", -32004)),
  ).toBe("Server origin changed · token not saved; Refresh and review the destination");
  expect(mcpCredentialFailure(rpc("synthetic-secret", -32004))).toBe(
    "Credential change outcome unknown · Refresh to reconcile",
  );
});
