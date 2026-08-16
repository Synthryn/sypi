/** Package-owned durable subscription usage and optional live refresh. */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readAtomicStateObject, updateAtomicStateObject, type JsonObject } from "./atomic-state.ts";
import { readProfileBlock, type EffectiveProfileOptions } from "./profile.ts";
import {
  createUsageSnapshotReader,
  type UsageSnapshot,
  type UsageSnapshotLedger,
  type UsageSnapshotProvider,
  type UsageSnapshotReader,
} from "./usage-snapshot.ts";

const DEFAULT_FRESHNESS_MS = 600_000;
const DEFAULT_WARN_AT = 75;
const DEFAULT_CRITICAL_AT = 90;
const USAGE_PATH = "usage-ledger.json";

/** Provider identities understood by the core subscription usage surface. */
export const CORE_USAGE_PROVIDER_IDS = ["anthropic"] as const;

interface StoredWindow {
  readonly utilization: number;
  readonly observedAt: number;
  readonly resetsAt?: number;
}

interface StoredProvider {
  readonly windows: Readonly<Record<string, StoredWindow>>;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function stringArrayOf(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const names: string[] = [];
  for (const entry of value as readonly unknown[]) {
    if (typeof entry !== "string") return undefined;
    names.push(entry);
  }
  return names;
}

interface LedgerTunables {
  /** Empty surfaces every window the ledger holds. */
  readonly windows: readonly string[];
  readonly warnAt: number;
  readonly criticalAt: number;
  readonly freshnessMs: number;
}

function ledgerTunables(profile: EffectiveProfileOptions | undefined): LedgerTunables {
  const block = profile === undefined ? undefined : readProfileBlock(profile, "usageLedger");
  return {
    windows: stringArrayOf(block?.["windows"]) ?? [],
    warnAt: numberOf(block?.["warn"]) ?? DEFAULT_WARN_AT,
    criticalAt: numberOf(block?.["critical"]) ?? DEFAULT_CRITICAL_AT,
    freshnessMs: numberOf(block?.["freshnessMs"]) ?? DEFAULT_FRESHNESS_MS,
  };
}

function parseLedger(value: JsonObject | undefined): Readonly<Record<string, StoredProvider>> {
  const providers = recordOf(value?.["providers"]);
  if (providers === undefined) return {};
  const result: Record<string, StoredProvider> = {};
  for (const [id, rawProvider] of Object.entries(providers)) {
    const windows = recordOf(recordOf(rawProvider)?.["windows"]);
    if (windows === undefined) continue;
    const stored: Record<string, StoredWindow> = {};
    for (const [name, rawWindow] of Object.entries(windows)) {
      const window = recordOf(rawWindow);
      const utilization = numberOf(window?.["utilization"]);
      const observedAt = numberOf(window?.["observedAt"]);
      if (utilization === undefined || observedAt === undefined) continue;
      const resetsAt = numberOf(window?.["resetsAt"]);
      stored[name] = { utilization, observedAt, ...(resetsAt === undefined ? {} : { resetsAt }) };
    }
    result[id] = { windows: stored };
  }
  return result;
}

function ledgerPath(agentDir: string): string {
  return join(agentDir, USAGE_PATH);
}

function ensureLedger(path: string): void {
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, '{\n  "providers": {}\n}\n', { encoding: "utf-8", flag: "wx", mode: 0o600 });
}

function snapshotFromLedger(
  agentDir: string,
  now: () => number,
  tunables: LedgerTunables,
): UsageSnapshot {
  // A missing ledger (undefined, no throw) is a genuinely fresh install: zero
  // usage, no warning. A throw (corrupt JSON, unreadable file) must not collapse
  // into that same empty shape, else the board can't tell "no usage" from "can't read".
  let stored: Readonly<Record<string, StoredProvider>> = {};
  let warning: string | undefined;
  try {
    stored = parseLedger(readAtomicStateObject(ledgerPath(agentDir)));
  } catch (error) {
    warning = error instanceof Error ? error.message : String(error);
  }
  const at = now();
  return {
    providers: Object.entries(stored).map(([id, provider]) => {
      const windows = Object.entries(provider.windows).filter(
        ([name]) => tunables.windows.length === 0 || tunables.windows.includes(name),
      );
      return {
        id,
        label: id === "anthropic" ? "Anthropic" : id,
        observedAt: Math.max(0, ...windows.map(([, window]) => window.observedAt)),
        items: windows.map(([name, window]) => ({
          kind: "window" as const,
          name,
          utilization: window.utilization,
          stale: at - window.observedAt > tunables.freshnessMs,
          expired: window.resetsAt !== undefined && at >= window.resetsAt,
          ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
        })),
      };
    }),
    warnAt: tunables.warnAt,
    criticalAt: tunables.criticalAt,
    freshnessMs: tunables.freshnessMs,
    ...(warning === undefined ? {} : { warning }),
  };
}

function readUsageWindows(body: unknown, now: number): Readonly<Record<string, StoredWindow>> {
  const record = recordOf(body);
  if (record === undefined) return {};
  const windows: Record<string, StoredWindow> = {};
  for (const [field, name] of [
    ["five_hour", "fiveHour"],
    ["seven_day", "sevenDay"],
  ] as const) {
    const window = recordOf(record[field]);
    const utilization = numberOf(window?.["utilization"]);
    if (utilization === undefined) continue;
    const resetText = stringOf(window?.["resets_at"]);
    const resetsAt = resetText === undefined ? undefined : Date.parse(resetText);
    windows[name] = {
      utilization,
      observedAt: now,
      ...(resetsAt === undefined || !Number.isFinite(resetsAt) ? {} : { resetsAt }),
    };
  }
  return windows;
}

function authorizationHeader(headers: Readonly<Record<string, string | null>>): string | undefined {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "authorization" && typeof value === "string" && value !== "")
      return value;
  }
  return undefined;
}

export interface RuntimeUsageSnapshotOptions {
  readonly agentDir: string;
  readonly modelRuntime: UsageAuthRuntime;
  /** Supplies the `usageLedger` block; omitting it keeps the built-in levels. */
  readonly profile?: EffectiveProfileOptions;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

/** Narrow credential boundary needed by the usage provider. */
export interface UsageAuthRuntime {
  checkAuth(provider: string): Promise<{ readonly type: "api_key" | "oauth" } | undefined>;
  getAuth(
    provider: string,
  ): Promise<
    { readonly auth: { readonly headers?: Readonly<Record<string, string | null>> } } | undefined
  >;
}

/** Bind package credentials and durable state to public extension snapshots. */
export function createRuntimeUsageSnapshotReader(
  options: RuntimeUsageSnapshotOptions,
): UsageSnapshotReader {
  const now = options.now ?? Date.now;
  const ledger: UsageSnapshotLedger = {
    readSnapshot: async () => {
      const snapshot = snapshotFromLedger(options.agentDir, now, ledgerTunables(options.profile));
      const configured = new Set<string>();
      for (const providerId of CORE_USAGE_PROVIDER_IDS) {
        if ((await options.modelRuntime.checkAuth(providerId)) !== undefined) {
          configured.add(providerId);
        }
      }
      return {
        ...snapshot,
        providers: snapshot.providers.filter((provider) => configured.has(provider.id)),
      };
    },
  };
  const provider: UsageSnapshotProvider = {
    refresh: async (): Promise<void> => {
      const authCheck = await options.modelRuntime.checkAuth("anthropic");
      if (authCheck?.type !== "oauth") return;
      const auth = await options.modelRuntime.getAuth("anthropic");
      const headers = auth?.auth.headers;
      if (headers === undefined) return;
      const authorization = authorizationHeader(headers);
      if (authorization === undefined) return;
      const response = await (options.fetchImpl ?? fetch)(
        "https://api.anthropic.com/api/oauth/usage",
        {
          headers: { Authorization: authorization, "anthropic-beta": "oauth-2025-04-20" },
          signal: AbortSignal.timeout(5_000),
        },
      );
      // A rejected or failed request leaves the true numbers unknown, so it must not
      // resolve like a refresh that landed: the caller would present the stale ledger
      // as current.
      if (!response.ok) {
        const remedy =
          response.status === 401
            ? "run /login anthropic to reconnect"
            : "retry, or run /login anthropic if credentials changed";
        throw new Error(`anthropic: usage refresh failed (HTTP ${response.status}); ${remedy}`);
      }
      const windows = readUsageWindows(await response.json(), now());
      if (Object.keys(windows).length === 0) return;
      const path = ledgerPath(options.agentDir);
      ensureLedger(path);
      updateAtomicStateObject(path, (current) => {
        const base = current ?? {};
        const providers = recordOf(base["providers"]) ?? {};
        const currentProvider = recordOf(providers["anthropic"]) ?? {};
        const currentWindows = recordOf(currentProvider["windows"]) ?? {};
        return {
          ...base,
          providers: {
            ...providers,
            anthropic: { ...currentProvider, windows: { ...currentWindows, ...windows } },
          },
        };
      });
    },
  };
  return createUsageSnapshotReader({ ledger, providers: [provider] });
}
