/** Local, host-resolved settings for the optional slop package. */

export interface SlopConfigContext {
  readonly ui: {
    notify(message: string, level?: "warning" | "error" | "info"): void;
  };
  readScopedSettings(name: string): Readonly<Record<string, unknown>> | undefined;
}

export interface SlopConfig {
  /** Ceiling on one git enumeration, in ms. */
  gitTimeoutMs: number;
  /**
   * Absurd-expansion guard: files one directory `paths` entry may expand to.
   * A repo-wide scan has no such cap — only explicit directory expansion does,
   * since a huge tree handed in by mistake shouldn't silently balloon the scan.
   */
  maxDirExpansionFiles: number;
}

export const DEFAULT_SLOP_CONFIG: Readonly<SlopConfig> = Object.freeze({
  gitTimeoutMs: 5_000,
  maxDirExpansionFiles: 2_000,
});

const warnedKeys = new Set<string>();

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function readPositiveInteger(
  ctx: SlopConfigContext,
  settings: Readonly<Record<string, unknown>>,
  key: keyof SlopConfig,
): number {
  const fallback = DEFAULT_SLOP_CONFIG[key];
  const value = settings[key];
  if (value === undefined) return fallback;
  const parsed = positiveInteger(value);
  if (parsed !== undefined) return parsed;
  if (!warnedKeys.has(key)) {
    warnedKeys.add(key);
    ctx.ui.notify(`slop setting ${key} must be a positive integer; using default`, "warning");
  }
  return fallback;
}

export function readSlopConfig(ctx: SlopConfigContext): SlopConfig {
  const settings = ctx.readScopedSettings("slop") ?? {};
  return {
    gitTimeoutMs: readPositiveInteger(ctx, settings, "gitTimeoutMs"),
    maxDirExpansionFiles: readPositiveInteger(ctx, settings, "maxDirExpansionFiles"),
  };
}

export function resetSlopConfigWarnings(): void {
  warnedKeys.clear();
}
