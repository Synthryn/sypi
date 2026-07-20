/**
 * jardopi-versiondrift/probe — feature-detect the live Pi host surface.
 *
 * Pi versions drift across machines (the 8GB Mac Mini, the laptop, a fresh
 * `pi install`). Extensions are loaded as TS under jiti, and a *named import of
 * an export that a given Pi version does not have resolves to `undefined`* — so
 * a capability the jardopi extensions rely on can vanish with no error, only a
 * silent no-op at the call site. This module makes that surface observable: it
 * probes the concrete `pi.*` methods jardopi depends on (a `typeof` check per
 * capability — never assuming an export exists) and pairs them with the running
 * Pi version, yielding a deterministic {@link HostProbe} with a stable
 * fingerprint. No LLM, no per-turn cost.
 *
 * The probed set is the *contract* jardopi extensions build on; T-236's identity
 * self-test reuses {@link HostProbe} and {@link EXPECTED_CAPABILITIES}.
 */
import { createHash } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * The `pi.*` capabilities the jardopi extensions rely on, in a stable order.
 * Every entry is a real member of Pi's `ExtensionAPI` (types.d.ts); on a
 * matching host all are present. On an older/newer Pi, a member added or removed
 * across versions shows up here as a drift — and an *absent* one is exactly the
 * silent-`undefined` breakage this extension exists to surface. `events` is the
 * only non-function member (an `EventBus` object); the rest are methods.
 */
export const EXPECTED_CAPABILITIES = [
  // Event bus + registration — breakage here is catastrophic for every extension.
  "on",
  "registerTool",
  "registerCommand",
  "registerShortcut",
  "registerFlag",
  "registerProvider",
  "unregisterProvider",
  "registerEntryRenderer",
  "registerMessageRenderer",
  // Session + messaging.
  "appendEntry",
  "sendMessage",
  "sendUserMessage",
  "setSessionName",
  "getSessionName",
  "setLabel",
  // Execution + tool introspection.
  "exec",
  "getActiveTools",
  "getAllTools",
  "setActiveTools",
  "getCommands",
  "getFlag",
  // Model + thinking control.
  "setModel",
  "getThinkingLevel",
  "setThinkingLevel",
  // Shared bus (object, not a method).
  "events",
] as const;

/** One capability name from {@link EXPECTED_CAPABILITIES}. */
export type Capability = (typeof EXPECTED_CAPABILITIES)[number];

/** A deterministic snapshot of the running host's jardopi-relevant surface. */
export interface HostProbe {
  /** Running Pi version (`pi --version`), or `"unknown"` when undetectable. */
  readonly piVersion: string;
  /** Presence of every expected capability. */
  readonly capabilities: Record<Capability, boolean>;
  /** Expected capabilities that ARE present, in {@link EXPECTED_CAPABILITIES} order. */
  readonly present: Capability[];
  /** Expected capabilities that are ABSENT — the silent-`undefined` risk set. */
  readonly missing: Capability[];
  /** Stable 12-hex digest of `version + present set`; a single-field drift key. */
  readonly fingerprint: string;
}

/**
 * Presence of every expected capability on `pi`. `events` must be a non-null
 * object; every other member must be a function. A missing member is `undefined`
 * under jiti, so both checks reject it — that is the whole point.
 */
export function probeCapabilities(pi: ExtensionAPI): Record<Capability, boolean> {
  const surface = pi as unknown as Record<string, unknown>;
  const capabilities = {} as Record<Capability, boolean>;
  for (const cap of EXPECTED_CAPABILITIES) {
    const value = surface[cap];
    capabilities[cap] =
      cap === "events" ? typeof value === "object" && value !== null : typeof value === "function";
  }
  return capabilities;
}

/** Stable fingerprint over the version and the present-capability set. */
export function fingerprint(piVersion: string, present: readonly string[]): string {
  return createHash("sha256")
    .update(`${piVersion}\n${[...present].join(",")}`)
    .digest("hex")
    .slice(0, 12);
}

/** Assemble a {@link HostProbe} from a version string and a capability map (pure). */
export function makeProbe(piVersion: string, capabilities: Record<Capability, boolean>): HostProbe {
  const present = EXPECTED_CAPABILITIES.filter((cap) => capabilities[cap]);
  const missing = EXPECTED_CAPABILITIES.filter((cap) => !capabilities[cap]);
  return {
    piVersion,
    capabilities,
    present,
    missing,
    fingerprint: fingerprint(piVersion, present),
  };
}

/** How long `pi --version` may run before we give up and report `"unknown"`. */
const VERSION_TIMEOUT_MS = 2_000;
/** First semver-shaped token in the `pi --version` output. */
const SEMVER = /\d+\.\d+\.\d+[\w.-]*/;

/**
 * The running Pi version via `pi --version` — the actual on-PATH binary, which
 * is the one that loaded this extension, so it reflects the host that would
 * break (not the repo's pinned `node_modules`). Best-effort: a non-zero exit, an
 * unparseable line, or a missing/failing `exec` all yield `"unknown"`, and the
 * capability fingerprint still detects drift on its own.
 */
export async function readPiVersion(pi: ExtensionAPI): Promise<string> {
  try {
    const result = await pi.exec("pi", ["--version"], { timeout: VERSION_TIMEOUT_MS });
    if (result.code !== 0) return "unknown";
    const match = SEMVER.exec(result.stdout);
    return match !== null && match[0] !== undefined ? match[0] : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Probe the live host: feature-detect capabilities (synchronous) and read the
 * version (async, injectable for tests). Deterministic and cheap.
 */
export async function probeHost(
  pi: ExtensionAPI,
  readVersion: () => Promise<string>,
): Promise<HostProbe> {
  const capabilities = probeCapabilities(pi);
  const piVersion = await readVersion();
  return makeProbe(piVersion, capabilities);
}
