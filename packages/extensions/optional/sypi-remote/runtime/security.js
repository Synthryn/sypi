import { createHash, randomBytes, randomUUID, webcrypto } from "node:crypto";
const SIGNATURE_WINDOW_MS = 120_000;
const NONCE_TTL_MS = 300_000;
function base64Url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}
function bodyHash(body) {
  return createHash("sha256").update(body).digest("base64url");
}
export function canonicalRequest(method, path, timestamp, nonce, body) {
  return `${method.toUpperCase()}\n${path}\n${timestamp}\n${nonce}\n${bodyHash(body)}`;
}
export class PairingTickets {
  #tickets = new Map();
  issue(now = Date.now()) {
    const value = base64Url(randomBytes(24));
    const expiresAt = now + 10 * 60_000;
    this.#tickets.set(value, expiresAt);
    return { value, expiresAt };
  }
  consume(value, now = Date.now()) {
    const expiresAt = this.#tickets.get(value);
    this.#tickets.delete(value);
    return expiresAt !== undefined && expiresAt > now;
  }
}
export class RequestVerifier {
  #nonces = new Map();
  async verify(request, path, body, devices, now = Date.now()) {
    const deviceId = request.headers["x-sypi-device"];
    const timestampText = request.headers["x-sypi-timestamp"];
    const nonce = request.headers["x-sypi-nonce"];
    const signatureText = request.headers["x-sypi-signature"];
    if (
      typeof deviceId !== "string" ||
      typeof timestampText !== "string" ||
      typeof nonce !== "string" ||
      typeof signatureText !== "string"
    ) {
      return undefined;
    }
    const timestamp = Number(timestampText);
    if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > SIGNATURE_WINDOW_MS)
      return undefined;
    const device = devices.find((candidate) => candidate.id === deviceId);
    if (device === undefined || !/^[A-Za-z0-9_-]{12,128}$/.test(nonce)) return undefined;
    try {
      const key = await webcrypto.subtle.importKey(
        "jwk",
        device.publicKey,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      );
      const valid = await webcrypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        Buffer.from(signatureText, "base64url"),
        Buffer.from(
          canonicalRequest(request.method ?? "GET", path, timestampText, nonce, body),
          "utf8",
        ),
      );
      if (!valid || !this.#acceptNonce(deviceId, nonce, now)) return undefined;
      return { device, timestamp };
    } catch {
      return undefined;
    }
  }
  dropDevice(deviceId) {
    this.#nonces.delete(deviceId);
  }
  #acceptNonce(deviceId, nonce, now) {
    if (!/^[A-Za-z0-9_-]{12,128}$/.test(nonce)) return false;
    const seen = this.#nonces.get(deviceId) ?? new Map();
    for (const [value, timestamp] of seen) {
      if (now - timestamp > NONCE_TTL_MS) seen.delete(value);
    }
    if (seen.has(nonce)) return false;
    seen.set(nonce, now);
    this.#nonces.set(deviceId, seen);
    return true;
  }
}
export function createDevice(name, publicKey, now) {
  const timestamp = now.toISOString();
  return {
    id: randomUUID(),
    name: name.replace(/\s+/g, " ").trim().slice(0, 64) || "browser",
    publicKey,
    createdAt: timestamp,
    lastSeenAt: timestamp,
  };
}
