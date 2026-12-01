import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlValue,
  parseControlFrame,
} from "../../../protocol/src/session-contract.ts";
import { reject, MAX_MANIFESTS } from "./manifest-values.ts";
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

// Parsed manifests keyed by exact content digest: bytes are always re-read and re-checked, so an
// edited, replaced or removed package can never be served a stale parse. Bounded, no timers.
const PARSED_CACHE_LIMIT = MAX_MANIFESTS * 2;

const parsedManifests = new Map<string, PluginManifest>();

// Deep-frozen cache products only; their validated form is derived once and reused by the graph check.
export const sealedManifests = new WeakMap<object, { bytes: number; validated?: PluginManifest }>();

/** The validated manifest in `bytes`; throws a manifest rejection when it is not one. */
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
    value = parseControlFrame(controlFrame(bytes)).value;
  } catch {
    reject("invalid-metadata");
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
