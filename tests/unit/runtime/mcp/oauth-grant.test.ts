import { expect, it } from "vitest";
import {
  decodeGrant,
  encodeGrant,
  type McpOAuthGrant,
} from "../../../../packages/runtime/src/mcp/oauth-grant.ts";

const grant: McpOAuthGrant = {
  clientId: "client",
  issuer: "https://issuer.example",
  tokenEndpoint: "https://issuer.example/token",
  resource: "https://mcp.example",
  accessToken: "access",
  account: "person@example.test",
  refreshToken: "refresh",
  expiresAt: 1_000,
};

/** What a damaged store could hold: the same envelope around arbitrary fields. */
const stored = (fields: object) =>
  `sypi-oauth.${Buffer.from(JSON.stringify(fields)).toString("base64url")}`;

it("round-trips a grant and refuses a stored one with a missing or mistyped field", () => {
  expect(decodeGrant(encodeGrant(grant))).toEqual(grant);
  const { issuer: _issuer, ...withoutIssuer } = grant;
  expect(() => decodeGrant(stored(withoutIssuer))).toThrow("Invalid MCP OAuth credential");
  expect(() => decodeGrant(stored({ ...grant, expiresAt: "soon" }))).toThrow(
    "Invalid MCP OAuth credential",
  );
  expect(() => decodeGrant(stored({ ...grant, refreshToken: 7 }))).toThrow(
    "Invalid MCP OAuth credential",
  );
  expect(() => decodeGrant(stored([]))).toThrow("Invalid MCP OAuth credential");
});

it("leaves a pasted bearer token alone", () => {
  expect(decodeGrant("plain-token")).toBeUndefined();
});
