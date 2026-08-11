import { webcrypto } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { signedRoutePath } from "./src/http.ts";
import { canonicalRequest, PairingTickets, RequestVerifier } from "./src/security.ts";
import type { RemoteDevice } from "./src/store.ts";

const PUBLIC_KEY: webcrypto.JsonWebKey = {
  kty: "EC",
  crv: "P-256",
  x: "CcW8C-v_qVJY117z-H4VOOqj4afCwwlEeCVoMnpzjfg",
  y: "BljVzz6oNjbsup6S2Ct23tzPVXaxHWUkRdmlVBcz39s",
  ext: true,
  key_ops: ["verify"],
};

const PRIVATE_KEY: webcrypto.JsonWebKey = {
  ...PUBLIC_KEY,
  d: "2zCFcTqXtBWwcaGlK3MfYk8xfS01QMXt_lU0DE_tj5o",
  key_ops: ["sign"],
};

const DEVICE: RemoteDevice = {
  id: "device-fixed",
  name: "test browser",
  publicKey: PUBLIC_KEY,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-01T00:00:00.000Z",
};

function request(signature: string, nonce = "fixednonce1234", method = "POST"): IncomingMessage {
  return {
    method,
    headers: {
      "x-sypi-device": DEVICE.id,
      "x-sypi-timestamp": "10000",
      "x-sypi-nonce": nonce,
      "x-sypi-signature": signature,
    },
  } as unknown as IncomingMessage;
}

describe("remote pairing and request security", () => {
  it("expires pairing links at the declared boundary and permits a fresh link", () => {
    const tickets = new PairingTickets();
    const expired = tickets.issue(1_000);
    expect(tickets.consume(expired.value, expired.expiresAt)).toBe(false);

    const fresh = tickets.issue(expired.expiresAt);
    expect(tickets.consume(fresh.value, fresh.expiresAt - 1)).toBe(true);
    expect(tickets.consume(fresh.value, fresh.expiresAt)).toBe(false);
  });

  it("does not let an invalid signature consume a valid request nonce", async () => {
    const body = Buffer.from('{"hello":"world"}');
    const path = "/api/messages";
    const timestamp = "10000";
    const nonce = "fixednonce1234";
    const privateKey = await webcrypto.subtle.importKey(
      "jwk",
      PRIVATE_KEY,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
    const signature = await webcrypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      Buffer.from(canonicalRequest("POST", path, timestamp, nonce, body), "utf8"),
    );
    const verifier = new RequestVerifier();

    expect(await verifier.verify(request("invalid"), path, body, [DEVICE], 10_000)).toBeUndefined();
    await expect(
      verifier.verify(
        request(Buffer.from(signature).toString("base64url")),
        path,
        body,
        [DEVICE],
        10_000,
      ),
    ).resolves.toMatchObject({ device: DEVICE, timestamp: 10_000 });
  });

  it("rejects a correctly signed request after its device is revoked", async () => {
    const body = Buffer.from("{}");
    const path = "/api/snapshot";
    const timestamp = "10000";
    const nonce = "revokednonce123";
    const privateKey = await webcrypto.subtle.importKey(
      "jwk",
      PRIVATE_KEY,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
    const signature = await webcrypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      Buffer.from(canonicalRequest("GET", path, timestamp, nonce, body), "utf8"),
    );
    const verifier = new RequestVerifier();
    const signed = request(Buffer.from(signature).toString("base64url"), nonce, "GET");

    expect(await verifier.verify(signed, path, body, [DEVICE], 10_000)).toMatchObject({
      device: DEVICE,
    });
    expect(await verifier.verify(signed, path, body, [], 10_000)).toBeUndefined();
  });

  it("binds signatures to the API route behind or outside the private mount", () => {
    expect(signedRoutePath({ url: "/api/snapshot?after=1" } as IncomingMessage)).toBe(
      "/api/snapshot?after=1",
    );
    expect(signedRoutePath({ url: "/sypi/api/snapshot?after=1" } as IncomingMessage)).toBe(
      "/api/snapshot?after=1",
    );
  });
});
