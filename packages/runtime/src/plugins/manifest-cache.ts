import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlValue,
  parseControlValue,
} from "../../../protocol/src/session-contract.ts";
import { ManifestRejection, reject } from "./manifest-values.ts";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { createHash } from "node:crypto";
import { parseManifest } from "./manifest-parse.ts";

export function controlFrame(bytes: Uint8Array): Uint8Array {
  if (bytes.length > MAX_CONTROL_FRAME_BYTES) reject("limit-exceeded");
  if (bytes.at(-1) === 0x0a) return bytes;
  if (bytes.length === MAX_CONTROL_FRAME_BYTES) reject("limit-exceeded");
  const frame = new Uint8Array(bytes.length + 1);
  frame.set(bytes);
  frame[bytes.length] = 0x0a;
  return frame;
}

// Keyed by content digest, so an edited or replaced package can never be served a stale parse.
const PARSED_CACHE_LIMIT = 512;

const parsedManifests = new Map<string, PluginManifest>();

export const sealedManifests = new WeakMap<object, { bytes: number; validated?: PluginManifest }>();

export function parseCachedManifest(bytes: Uint8Array): PluginManifest {
  const digest = createHash("sha256").update(bytes).digest("hex");
  const cached = parsedManifests.get(digest);
  if (cached) {
    parsedManifests.delete(digest);
    parsedManifests.set(digest, cached);
    return cached;
  }
  let value: ControlValue;
  try {
    value = parseControlValue(controlFrame(bytes), MAX_CONTROL_FRAME_BYTES, true);
  } catch {
    throw new ManifestRejection(
      "invalid-metadata",
      undefined,
      "not strict JSON (no comments, duplicate keys or unsafe numbers)",
    );
  }
  const manifest = immutable(parseManifest(value));
  sealedManifests.set(manifest, { bytes: Buffer.byteLength(JSON.stringify(manifest)) });
  parsedManifests.set(digest, manifest);
  if (parsedManifests.size > PARSED_CACHE_LIMIT) {
    const oldest = parsedManifests.keys().next().value;
    if (oldest !== undefined) parsedManifests.delete(oldest);
  }
  return manifest;
}

export function immutable<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}

/** True when `value` is a manifest the parser accepts, e.g. the archive's own parsed JSON. */
export function isManifest(value: unknown): value is PluginManifest {
  try {
    parseCachedManifest(Buffer.from(JSON.stringify(value)));
    return true;
  } catch {
    return false;
  }
}
