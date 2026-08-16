import { createHash, randomBytes, randomUUID, webcrypto } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { RemoteDevice, RemoteDeviceRole } from "./store.ts";

const SIGNATURE_WINDOW_MS = 120_000;
const NONCE_TTL_MS = 300_000;

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function bodyHash(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("base64url");
}

function p256Coordinate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9_-]{43}$/u.test(value) &&
    Buffer.from(value, "base64url").byteLength === 32
  );
}

export async function validateDevicePublicKey(
  publicKey: webcrypto.JsonWebKey,
): Promise<webcrypto.JsonWebKey | undefined> {
  if (
    publicKey.kty !== "EC" ||
    publicKey.crv !== "P-256" ||
    !p256Coordinate(publicKey.x) ||
    !p256Coordinate(publicKey.y) ||
    publicKey.d !== undefined ||
    publicKey.ext === false ||
    (publicKey.key_ops !== undefined &&
      (publicKey.key_ops.length !== 1 || publicKey.key_ops[0] !== "verify"))
  ) {
    return undefined;
  }
  const normalized: webcrypto.JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    x: publicKey.x,
    y: publicKey.y,
    ext: true,
    key_ops: ["verify"],
  };
  try {
    const imported = await webcrypto.subtle.importKey(
      "jwk",
      normalized,
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["verify"],
    );
    if (imported.type !== "public") return undefined;
    return await webcrypto.subtle.exportKey("jwk", imported);
  } catch {
    return undefined;
  }
}

export function canonicalRequest(
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
  body: Uint8Array,
): string {
  return `${method.toUpperCase()}\n${path}\n${timestamp}\n${nonce}\n${bodyHash(body)}`;
}

export interface PairTicket {
  readonly value: string;
  readonly expiresAt: number;
}

export class PairingTickets {
  readonly #tickets = new Map<string, number>();

  issue(now = Date.now()): PairTicket {
    const value = base64Url(randomBytes(24));
    const expiresAt = now + 10 * 60_000;
    this.#tickets.set(value, expiresAt);
    return { value, expiresAt };
  }

  consume(value: string, now = Date.now()): boolean {
    const expiresAt = this.#tickets.get(value);
    this.#tickets.delete(value);
    return expiresAt !== undefined && expiresAt > now;
  }
}

export interface VerifiedDevice {
  readonly device: RemoteDevice;
  readonly timestamp: number;
}

export class RequestVerifier {
  readonly #nonces = new Map<string, Map<string, number>>();

  async verify(
    request: IncomingMessage,
    path: string,
    body: Uint8Array,
    devices: readonly RemoteDevice[],
    now = Date.now(),
  ): Promise<VerifiedDevice | undefined> {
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

  dropDevice(deviceId: string): void {
    this.#nonces.delete(deviceId);
  }

  #acceptNonce(deviceId: string, nonce: string, now: number): boolean {
    if (!/^[A-Za-z0-9_-]{12,128}$/.test(nonce)) return false;
    const seen = this.#nonces.get(deviceId) ?? new Map<string, number>();
    for (const [value, timestamp] of seen) {
      if (now - timestamp > NONCE_TTL_MS) seen.delete(value);
    }
    if (seen.has(nonce)) return false;
    seen.set(nonce, now);
    this.#nonces.set(deviceId, seen);
    return true;
  }
}

export function createDevice(
  name: string,
  publicKey: webcrypto.JsonWebKey,
  now: Date,
  role: RemoteDeviceRole = "member",
): RemoteDevice {
  const timestamp = now.toISOString();
  return {
    id: randomUUID(),
    name: name.replace(/\s+/g, " ").trim().slice(0, 64) || "browser",
    publicKey,
    role,
    createdAt: timestamp,
    lastSeenAt: timestamp,
  };
}
