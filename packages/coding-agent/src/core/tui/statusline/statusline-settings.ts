/**
 * sypi-statusline/statusline-settings — the profile's `statusline` block, read
 * defensively. Every key is validated on its own so one mistyped value falls
 * back to its default and warns once, never zeroing its siblings; the resolved
 * shape is what both the first build and the deferred fill carry.
 */
import { DEFAULT_CONTEXT_THRESHOLDS } from "./hud-format.ts";
import { STATUSLINE_SEGMENT_IDS } from "./hud-layout.ts";
import { STATUSLINE_ORDER_NONE } from "./statusline-order.ts";
import { DEFAULT_USAGE_THRESHOLDS, type Thresholds } from "./usage.ts";

/** Resolved statusline segment toggles + thresholds for the active profile. */
export interface StatuslineSettings {
  /** Show the tempo ledger line (TTFT + gated gen-speed). */
  tempo: boolean;
  /** Show the last-turn latency segment. */
  latency: boolean;
  /** Show the always-visible usage-limit peak pill. */
  usageLimit: boolean;
  /** Render the context cell as a fill meter (bar) rather than bare `context N%`. */
  contextMeter: boolean;
  /** Show the file:line the agent is currently touching. */
  follow: boolean;
  /** Show the egress ledger (distinct hosts touched this session). */
  egress: boolean;
  /** Warn/critical thresholds for the usage segments. */
  usageThresholds: Thresholds;
  /** The profile stated `thresholds.usage`; otherwise the ledger's config owns
   *  the levels and this default is never applied. */
  usageThresholdsSet: boolean;
  /** Warn/critical thresholds for the context meter. */
  contextThresholds: Thresholds;
  /** Segment ids in display order (whitelist); empty = built-in order. */
  order: readonly string[];
}

/** All segments off, thresholds at their defaults — the pre-config baseline. */
export function defaultStatuslineSettings(): StatuslineSettings {
  return {
    tempo: false,
    latency: false,
    usageLimit: false,
    contextMeter: false,
    follow: false,
    egress: false,
    usageThresholds: DEFAULT_USAGE_THRESHOLDS,
    usageThresholdsSet: false,
    contextThresholds: DEFAULT_CONTEXT_THRESHOLDS,
    order: [],
  };
}

/** Read a `{ warn, critical }` pair defensively, falling back per-field. */
function readThresholds(raw: unknown, fallback: Thresholds): Thresholds {
  if (typeof raw !== "object" || raw === null) return fallback;
  const rec = raw as Record<string, unknown>;
  return {
    warn: typeof rec["warn"] === "number" ? rec["warn"] : fallback.warn,
    critical: typeof rec["critical"] === "number" ? rec["critical"] : fallback.critical,
  };
}

/** Accept only a real boolean; anything else is a mistype → default + warn. */
const asBool = (raw: unknown): boolean | undefined => (typeof raw === "boolean" ? raw : undefined);

/** Accept only an object for the `thresholds` sub-block (fields read per-field). */
const asRecord = (raw: unknown): Record<string, unknown> | undefined =>
  typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : undefined;

const warnedSettings = new Set<string>();

/** Drop one-shot setting warnings between isolated test sessions. */
export function resetStatuslineSettingsWarnings(): void {
  warnedSettings.clear();
}

function describeSetting(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function statuslineConfig(
  block: unknown,
  onBadKey: ((message: string) => void) | undefined,
): {
  tempo: boolean;
  latency: boolean;
  usageLimit: boolean;
  contextMeter: boolean;
  follow: boolean;
  egress: boolean;
  order: string[];
  thresholds: Record<string, unknown>;
} {
  const record =
    typeof block === "object" && block !== null ? (block as Record<string, unknown>) : undefined;
  const invalid = (key: string, raw: unknown): void => {
    if (!warnedSettings.has(key)) {
      warnedSettings.add(key);
      onBadKey?.(
        `profile setting "statusline.${key}" is invalid (got ${describeSetting(raw)}) — using the default`,
      );
    }
  };
  const boolean = (key: string): boolean => {
    const raw = record?.[key];
    if (raw === undefined) return false;
    const accepted = asBool(raw);
    if (accepted !== undefined) return accepted;
    invalid(key, raw);
    return false;
  };
  const rawThresholds = record?.["thresholds"];
  const thresholds = rawThresholds === undefined ? {} : asRecord(rawThresholds);
  if (rawThresholds !== undefined && thresholds === undefined) invalid("thresholds", rawThresholds);
  const rawOrder = record?.["order"];
  const order: string[] = [];
  if (rawOrder !== undefined) {
    if (!Array.isArray(rawOrder)) {
      invalid("order", rawOrder);
    } else {
      const seen = new Set<string>();
      for (const entry of rawOrder) {
        // The "show nothing" marker is not a segment, but it must survive the
        // parse: dropping it leaves [], which the HUD reads as "show them all".
        if (
          typeof entry !== "string" ||
          (entry !== STATUSLINE_ORDER_NONE && !STATUSLINE_SEGMENT_IDS.includes(entry))
        ) {
          invalid("order", entry);
          continue;
        }
        if (seen.has(entry)) continue;
        seen.add(entry);
        order.push(entry);
      }
    }
  }
  return {
    tempo: boolean("tempo"),
    latency: boolean("latency"),
    usageLimit: boolean("usageLimit"),
    contextMeter: boolean("contextMeter"),
    follow: boolean("follow"),
    egress: boolean("egress"),
    order,
    thresholds: thresholds ?? {},
  };
}

/** Resolve the segment toggles + thresholds via the shared per-key defensive
 *  read: a bad value in one key falls back to its default, never the siblings. */
export function readStatuslineSettings(
  statusline: unknown,
  options?: { onBadKey?: (message: string) => void },
): StatuslineSettings {
  const parsed = statuslineConfig(statusline, options?.onBadKey);
  const { thresholds, ...toggles } = parsed;
  return {
    ...toggles,
    usageThresholds: readThresholds(thresholds["usage"], DEFAULT_USAGE_THRESHOLDS),
    usageThresholdsSet: thresholds["usage"] !== undefined,
    contextThresholds: readThresholds(thresholds["context"], DEFAULT_CONTEXT_THRESHOLDS),
  };
}
