/**
 * jardopi-statusline — themed HUD footer + maple theme (PLAN ext #8, H2).
 *
 * Replaces Pi's built-in footer (`ctx.ui.setFooter`) with a single jardopi
 * statusline below the chat/editor — no duplicate footers. A module-owned 1s
 * timer (plus throttled `message_update`) keeps it live so CPU/MEM, tps, the
 * session clock, and reset countdowns move without a turn boundary:
 *   L1: model · effort · context% · ↑/↓ tokens + cache% · $cost · tps · CPU/MEM bars
 *   L2: ~/dir · profile · branch (+↑N, diff stats) · elapsed · goal
 *   one row per authed provider: `<icon> Claude  5h <bar> 42%  7d <bar> 18%  <reset>`
 *   warnings row (only when active): /fuckit bypass · ULTRACODE
 * Bars scale with the terminal width; all colors come from theme tokens, so the
 * HUD follows the active theme. Ships the "maple" theme, installs it into Pi's
 * custom-themes dir on session start, and applies the active profile's theme
 * (default "maple"). Rendering is pure and unit-tested; host CPU/MEM sampling
 * uses node:os builtins only, cached ~1s. Cross-extension state (/fuckit,
 * subagent usage, ultracode) is read from session entries only (L1).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, freemem, homedir, loadavg, totalmem } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionUIContext,
  Theme,
  ThemeColor,
} from "@earendil-works/pi-coding-agent";
import { VERSION } from "@earendil-works/pi-coding-agent";
import {
  activeProfile,
  agentDir,
  clampLines,
  getUsage,
  readProfile,
  type ProviderUsage,
  type UsageWindow,
} from "../../core/index.ts";

/** The factory Pi's `ctx.ui.setFooter` expects (tui, theme) => Component. */
type FooterFactory = NonNullable<Parameters<ExtensionUIContext["setFooter"]>[0]>;
/** The slice of Pi's Theme the pure renderer needs (fake-able in tests). */
export type HudStyle = Pick<Parameters<FooterFactory>[1], "fg">;

/** One colored fragment of a statusline line. */
export interface Span {
  color: ThemeColor;
  text: string;
}

const THEME_NAME = "maple";

/**
 * Nerd Font glyphs (single-unit BMP private-use codepoints — the user runs an
 * NF-patched terminal). Kept as named constants; exported so tests reference
 * them by name instead of magic characters.
 */
export const ICONS = {
  cpu: "",
  mem: "",
  branch: "",
  elapsed: "",
  reset: "",
  effort: "",
  warning: "",
  context: "",
  cache: "",
  ultra: "",
  agent: "",
  claude: "",
  openai: "",
  grok: "",
} as const;

const PROVIDERS: Array<{ id: string; label: string; icon: string }> = [
  { id: "anthropic", label: "Claude", icon: ICONS.claude },
  { id: "openai", label: "OpenAI", icon: ICONS.openai },
  { id: "xai", label: "Grok", icon: ICONS.grok },
];
/** Below this width provider rows collapse to one line and CPU/MEM hides. */
const NARROW_COLUMNS = 80;
const SEP: Span = { color: "dim", text: " · " };

export interface DiffStat {
  files: number;
  insertions: number;
  deletions: number;
}

export interface HudState {
  modelName: string;
  effort?: string;
  contextPercent?: number;
  tokensUp?: number;
  tokensDown?: number;
  cacheHitPercent?: number;
  costUsd?: number;
  /** Main-agent tokens/sec during streaming. */
  tps?: number;
  /** Subagent tokensLast10s (the `(+M)` suffix). */
  subagentTps?: number;
  profile: string;
  dir?: string;
  branch?: string;
  unpushed?: number;
  diff?: DiffStat;
  /** Session start epoch ms (for the elapsed clock). */
  sessionStartMs?: number;
  goal?: string;
  /** The agent the session is acting as (jardopi.subagents.active); omitted for the neutral default. */
  activeAgent?: string;
  usage: Array<{ label: string; icon?: string; usage: ProviderUsage }>;
  sys?: SysStats;
  /** /fuckit permission bypass is active. */
  bypass?: boolean;
  /** Ultracode mode is active. */
  ultracode?: boolean;
}

// ── pure rendering ──────────────────────────────────────────────────────────

/** A `cells`-wide utilization bar (default 5 cells). */
export function bar(utilization: number, cells: number = 5): string {
  const filled = Math.max(0, Math.min(cells, Math.round((utilization / 100) * cells)));
  return "▓".repeat(filled) + "░".repeat(cells - filled);
}

/** Width-proportional bar cell count, clamped to [5, 20], so bars grow with the terminal. */
export function barCells(columns: number): number {
  return Math.max(5, Math.min(20, Math.round(columns / 12)));
}

/** Theme token for a subscription-window utilization percentage. */
export function usageColor(utilization: number): ThemeColor {
  if (utilization >= 90) return "error";
  if (utilization >= 70) return "warning";
  return "success";
}

/** Theme token for a host-load percentage (CPU/MEM). */
export function levelColor(percent: number): ThemeColor {
  if (percent >= 95) return "error";
  if (percent >= 85) return "warning";
  return "muted";
}

/** Theme token for the context-window fill (success → warning ≥70 → error ≥90). */
export function contextColor(percent: number): ThemeColor {
  if (percent >= 90) return "error";
  if (percent >= 70) return "warning";
  return "success";
}

/** Reset countdown with a spaced reset icon: `<icon> 2h04` / `<icon> 40m` / `<icon> now`. */
export function formatReset(resetsAt: string | undefined, now: number): string {
  if (resetsAt === undefined) return "";
  const ms = Date.parse(resetsAt) - now;
  if (Number.isNaN(ms) || ms <= 0) return `${ICONS.reset} now`;
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${ICONS.reset} ${h}h${String(m).padStart(2, "0")}` : `${ICONS.reset} ${m}m`;
}

/** Compact token count: 1200 → "1.2k", 340000 → "340k", 2500000 → "2.5M". */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/** GiB with one decimal under 10: 16 GiB → "16", 3.5 GiB → "3.5". */
export function formatGib(bytes: number): string {
  const gib = bytes / 2 ** 30;
  return gib >= 10 ? String(Math.round(gib)) : gib.toFixed(1);
}

/** Session duration: `<1m` / `23m` / `1h23m`. */
export function formatElapsed(ms: number): string {
  if (Number.isNaN(ms) || ms < 60_000) return "<1m";
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h${String(m).padStart(2, "0")}m` : `${m}m`;
}

/** The `(+M)` tps suffix and main rate, or undefined when neither is present. */
function tpsText(tps: number | undefined, sub: number | undefined): string | undefined {
  const hasMain = tps !== undefined;
  const hasSub = sub !== undefined && sub > 0;
  if (!hasMain && !hasSub) return undefined;
  const main = `${Math.round(tps ?? 0)} tok/s`;
  return hasSub ? `${main}(+${sub})` : main;
}

function windowSpans(
  label: string,
  window: UsageWindow | undefined,
  cells: number,
): Span[] | undefined {
  if (window === undefined) return undefined;
  return [
    { color: "muted", text: `${label} ` },
    { color: usageColor(window.utilization), text: bar(window.utilization, cells) },
    { color: "muted", text: ` ${Math.round(window.utilization)}%` },
  ];
}

export function providerRow(
  label: string,
  icon: string,
  usage: ProviderUsage,
  now: number,
  cells: number,
): Span[] {
  const name = icon === "" ? label : `${icon} ${label}`;
  const segments = [
    windowSpans("5h", usage.fiveHour, cells),
    windowSpans("7d", usage.sevenDay, cells),
  ].filter((segment): segment is Span[] => segment !== undefined);
  if (segments.length === 0) return [{ color: "text", text: name }];
  const spans: Span[] = [{ color: "text", text: name.padEnd(10) }];
  segments.forEach((segment, i) => {
    if (i > 0) spans.push({ color: "dim", text: "  " });
    spans.push(...segment);
  });
  const reset = formatReset(usage.fiveHour?.resetsAt ?? usage.sevenDay?.resetsAt, now);
  if (reset !== "") spans.push({ color: "dim", text: `  ${reset}` });
  return spans;
}

export function providerCompact(label: string, usage: ProviderUsage, now: number): Span[] {
  const parts: string[] = [];
  let worst = 0;
  if (usage.fiveHour !== undefined) {
    parts.push(`${Math.round(usage.fiveHour.utilization)}%`);
    worst = Math.max(worst, usage.fiveHour.utilization);
  }
  if (usage.sevenDay !== undefined) {
    parts.push(`${Math.round(usage.sevenDay.utilization)}%`);
    worst = Math.max(worst, usage.sevenDay.utilization);
  }
  const spans: Span[] = [
    { color: "text", text: `${label} ` },
    { color: usageColor(worst), text: parts.join("/") },
  ];
  const reset = formatReset(usage.fiveHour?.resetsAt ?? usage.sevenDay?.resetsAt, now);
  if (reset !== "") spans.push({ color: "dim", text: ` ${reset}` });
  return spans;
}

/** CPU + MEM bar segments for the HUD (already-sampled stats in, spans out). */
export function sysSpans(stats: SysStats, cells: number): Span[][] {
  const groups: Span[][] = [];
  if (stats.cpuPercent !== undefined) {
    const color = levelColor(stats.cpuPercent);
    groups.push([
      { color: "muted", text: `${ICONS.cpu} ` },
      { color, text: bar(stats.cpuPercent, cells) },
      { color, text: ` ${Math.round(stats.cpuPercent)}%` },
    ]);
  }
  const memColor = levelColor(stats.memPercent);
  groups.push([
    { color: "muted", text: `${ICONS.mem} ` },
    { color: memColor, text: bar(stats.memPercent, cells) },
    {
      color: memColor,
      text: ` ${formatGib(stats.memUsedBytes)}/${formatGib(stats.memTotalBytes)}Gi`,
    },
  ]);
  return groups;
}

/** The warnings line: /fuckit bypass and/or ULTRACODE, or empty when neither is active. */
export function warningsRow(state: HudState): Span[] {
  const spans: Span[] = [];
  if (state.bypass === true) {
    spans.push({ color: "error", text: `${ICONS.warning} PERMISSIONS BYPASSED (/fuckit off)` });
  }
  if (state.ultracode === true) {
    if (spans.length > 0) spans.push({ color: "dim", text: "  " });
    spans.push({ color: "accent", text: `${ICONS.ultra} ULTRACODE` });
  }
  return spans;
}

function joinGroups(groups: Span[][]): Span[] {
  const line: Span[] = [];
  groups.forEach((group, i) => {
    if (i > 0) line.push({ ...SEP });
    line.push(...group);
  });
  return line;
}

/** Pure HUD renderer: state → lines of colored spans (no ANSI, no I/O). */
export function renderHud(state: HudState, now: number, columns: number): Span[][] {
  const narrow = columns < NARROW_COLUMNS;
  const cells = barCells(columns);

  const l1: Span[][] = [[{ color: "accent", text: state.modelName }]];
  if (state.effort !== undefined) {
    l1.push([{ color: "muted", text: `${ICONS.effort} ${state.effort}` }]);
  }
  if (state.contextPercent !== undefined) {
    const pct = Math.round(state.contextPercent);
    l1.push([{ color: contextColor(pct), text: `${ICONS.context} ${pct}%` }]);
  }
  if (state.tokensUp !== undefined || state.tokensDown !== undefined) {
    const group: Span[] = [
      {
        color: "muted",
        text: `↑${formatTokens(state.tokensUp ?? 0)} ↓${formatTokens(state.tokensDown ?? 0)}`,
      },
    ];
    if (state.cacheHitPercent !== undefined) {
      group.push({ color: "dim", text: ` ${ICONS.cache} ${Math.round(state.cacheHitPercent)}%` });
    }
    l1.push(group);
  }
  if (state.costUsd !== undefined) {
    l1.push([{ color: "text", text: `$${state.costUsd.toFixed(2)}` }]);
  }
  const tps = tpsText(state.tps, state.subagentTps);
  if (tps !== undefined) l1.push([{ color: "dim", text: tps }]);
  if (!narrow && state.sys !== undefined) l1.push(...sysSpans(state.sys, cells));

  const l2: Span[][] = [];
  if (state.dir !== undefined) l2.push([{ color: "dim", text: state.dir }]);
  l2.push([{ color: "success", text: state.profile }]);
  if (state.activeAgent !== undefined) {
    l2.push([{ color: "accent", text: `${ICONS.agent} ${state.activeAgent}` }]);
  }
  if (state.branch !== undefined) {
    const group: Span[] = [{ color: "text", text: `${ICONS.branch} ${state.branch}` }];
    if (state.unpushed !== undefined && state.unpushed > 0) {
      group.push({ color: "warning", text: ` ↑${state.unpushed}` });
    }
    if (state.diff !== undefined && state.diff.files > 0) {
      group.push({ color: "dim", text: `  ${state.diff.files}` });
      group.push({ color: "success", text: ` +${state.diff.insertions}` });
      group.push({ color: "error", text: ` -${state.diff.deletions}` });
    }
    l2.push(group);
  }
  if (state.sessionStartMs !== undefined) {
    l2.push([
      { color: "muted", text: `${ICONS.elapsed} ${formatElapsed(now - state.sessionStartMs)}` },
    ]);
  }
  if (state.goal !== undefined) l2.push([{ color: "borderAccent", text: ` ${state.goal}` }]);

  const lines: Span[][] = [joinGroups(l1), joinGroups(l2)];
  if (state.usage.length > 0) {
    if (narrow) {
      lines.push(joinGroups(state.usage.map((u) => providerCompact(u.label, u.usage, now))));
    } else {
      for (const u of state.usage) {
        lines.push(providerRow(u.label, u.icon ?? "", u.usage, now, cells));
      }
    }
  }
  const warn = warningsRow(state);
  if (warn.length > 0) lines.push(warn);
  return lines;
}

/** Apply theme colors to rendered span lines. */
export function paint(lines: Span[][], style: HudStyle): string[] {
  return lines.map((line) => line.map((span) => style.fg(span.color, span.text)).join(""));
}

// ── host CPU/MEM sampling (node:os only, cached ~1s) ─────────────────────────

export interface CpuTimes {
  idle: number;
  total: number;
}

export interface SysStats {
  /** 0-100; sampled CPU busy delta (normalized 1-min load on first sample). */
  cpuPercent?: number;
  /** 0-100. */
  memPercent: number;
  memUsedBytes: number;
  memTotalBytes: number;
}

export interface SysReaders {
  cpu: () => CpuTimes;
  /** total + genuinely-available bytes (available excludes only truly-used memory). */
  mem: () => { total: number; available: number };
  load: () => { load1: number; cores: number };
}

export function readCpuTimes(): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus()) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total };
}

/**
 * macOS `vm_stat` → available bytes = (free + inactive + speculative + purgeable)
 * pages × page size. These are all reclaimable, unlike `os.freemem()` which
 * counts only truly-free pages and so reports ~99% used on cache-heavy macOS.
 * Returns 0 when the output can't be parsed (caller falls back).
 */
export function parseVmStatAvailable(out: string): number {
  const pageSize = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 0);
  if (pageSize <= 0) return 0;
  const pages = (label: string): number => {
    const match = new RegExp(`Pages ${label}:\\s+(\\d+)`).exec(out);
    return match?.[1] !== undefined ? Number(match[1]) : 0;
  };
  return (pages("free") + pages("inactive") + pages("speculative") + pages("purgeable")) * pageSize;
}

/** Linux `/proc/meminfo` → {total, available} bytes (MemAvailable, else MemFree). */
export function parseMeminfo(text: string): { total: number; available: number } | undefined {
  const kb = (label: string): number | undefined => {
    const match = new RegExp(`^${label}:\\s+(\\d+)\\s+kB`, "m").exec(text);
    return match?.[1] !== undefined ? Number(match[1]) * 1024 : undefined;
  };
  const total = kb("MemTotal");
  if (total === undefined) return undefined;
  return { total, available: kb("MemAvailable") ?? kb("MemFree") ?? 0 };
}

/**
 * Real host memory. `available` counts reclaimable memory (file cache / inactive
 * pages), so `used = total - available` reflects actual pressure. `os.freemem()`
 * excludes that on macOS/Linux and hugely overstates used; Windows' `freemem()`
 * already reports available physical memory, so it stays the fallback. One cheap
 * `vm_stat` subprocess on macOS, cached with the 1s sample; any error falls back.
 */
export function readMemory(): { total: number; available: number } {
  const total = totalmem();
  try {
    if (process.platform === "darwin") {
      const available = parseVmStatAvailable(
        execFileSync("vm_stat", [], { encoding: "utf8", timeout: 1_000 }),
      );
      if (available > 0) return { total, available: Math.min(total, available) };
    } else if (process.platform === "linux") {
      const parsed = parseMeminfo(readFileSync("/proc/meminfo", "utf8"));
      if (parsed !== undefined) {
        return { total: parsed.total, available: Math.min(parsed.total, parsed.available) };
      }
    }
    return { total, available: freemem() };
  } catch {
    return { total, available: freemem() };
  }
}

const defaultReaders: SysReaders = {
  cpu: readCpuTimes,
  mem: readMemory,
  load: () => ({ load1: loadavg()[0] ?? 0, cores: cpus().length }),
};

/** Busy CPU percentage between two cumulative samples (undefined when no time passed). */
export function cpuPercentBetween(prev: CpuTimes, next: CpuTimes): number | undefined {
  const total = next.total - prev.total;
  if (total <= 0) return undefined;
  const busy = total - (next.idle - prev.idle);
  return Math.min(100, Math.max(0, (busy / total) * 100));
}

const SYS_TTL_MS = 1_000;
let sysCache: { fetchedAt: number; stats: SysStats; sample: CpuTimes } | undefined;

/** Drop the cached sample (tests). */
export function clearSysCache(): void {
  sysCache = undefined;
}

/**
 * Host CPU/MEM stats, cached ~1s so the HUD visibly moves. CPU% is the busy
 * delta between the previous and current `os.cpus()` sample; the first sample
 * uses the normalized 1-minute load average. MEM uses real available memory
 * (one cached `vm_stat`/`/proc/meminfo` read; see readMemory).
 */
export function getSysStats(
  now: number = Date.now(),
  readers: SysReaders = defaultReaders,
): SysStats {
  const cached = sysCache;
  if (cached !== undefined && now - cached.fetchedAt < SYS_TTL_MS) return cached.stats;

  const sample = readers.cpu();
  let cpu: number | undefined;
  if (cached === undefined) {
    const { load1, cores } = readers.load();
    cpu = cores > 0 ? Math.min(100, Math.max(0, (load1 / cores) * 100)) : undefined;
  } else {
    cpu = cpuPercentBetween(cached.sample, sample);
  }
  const { total, available } = readers.mem();
  const memUsedBytes = Math.max(0, total - available);
  const stats: SysStats = {
    memUsedBytes,
    memTotalBytes: total,
    memPercent: total > 0 ? (memUsedBytes / total) * 100 : 0,
    ...(cpu !== undefined ? { cpuPercent: cpu } : {}),
  };
  sysCache = { fetchedAt: now, stats, sample };
  return stats;
}

// ── startup header (JardoPi wordmark) ───────────────────────────────────────

/** "JARDO" block-pixel rows, rendered in the theme's foreground colour. */
const JARDO_ROWS: readonly string[] = [
  "█████  ███  ████  ████   ███   ",
  "   ██ █   █ █   █ █   █ █   █  ",
  "   ██ █████ ████  █   █ █   █  ",
  "█  ██ █   █ █  █  █   █ █   █  ",
  " ███  █   █ █   █ ████   ███   ",
];

/** "PI" block-pixel rows, rendered in the theme accent to emphasise Pi. */
const PI_ROWS: readonly string[] = [
  "████  ███",
  "█   █  █ ",
  "████   █ ",
  "█      █ ",
  "█     ███",
];

const LOGO_WIDTH = 40;

/**
 * Build the JardoPi startup wordmark for `ctx.ui.setHeader`. "JARDO" renders in
 * the theme foreground, "PI" in the accent. Falls back to a compact single-line
 * mark when the terminal is narrower than the wordmark.
 */
export function renderLogo(theme: Theme, width: number): string[] {
  const subtitle = `${theme.fg("muted", "personal pi coding-agent")}${theme.fg("dim", `  ·  jardopi v${JARDOPI_VERSION} · pi v${VERSION}`)}`;
  if (width < LOGO_WIDTH) {
    return ["", `${theme.fg("text", "Jardo")}${theme.fg("accent", "Pi")}`, subtitle, ""];
  }
  const rows = JARDO_ROWS.map((jardo, i) => {
    const pi = PI_ROWS[i] ?? "";
    return `${theme.fg("text", jardo)}${theme.fg("accent", pi)}`;
  });
  return ["", ...rows, "", subtitle, ""];
}

// ── maple theme install + apply ─────────────────────────────────────────────

const themeAssetPath = fileURLToPath(new URL("./maple.json", import.meta.url));

const jardopiPackagePath = fileURLToPath(new URL("../../package.json", import.meta.url));

/** Resolve jardopi's own version from the root `package.json` (source of truth). */
function readJardopiVersion(): string {
  const parsed: unknown = JSON.parse(readFileSync(jardopiPackagePath, "utf8"));
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    typeof (parsed as { version?: unknown }).version === "string"
  ) {
    return (parsed as { version: string }).version;
  }
  return "0.0.0";
}

const JARDOPI_VERSION = readJardopiVersion();

/**
 * Copy the bundled maple theme into Pi's custom-themes dir (idempotent —
 * only writes when missing or stale). Returns the installed path.
 */
export function installMapleTheme(themesDir: string = join(agentDir(), "themes")): string {
  mkdirSync(themesDir, { recursive: true });
  const target = join(themesDir, `${THEME_NAME}.json`);
  const source = readFileSync(themeAssetPath, "utf8");
  if (!existsSync(target) || readFileSync(target, "utf8") !== source) {
    writeFileSync(target, source);
  }
  return target;
}

function applyProfileTheme(ctx: ExtensionContext): void {
  const desired = readProfile(activeProfile(ctx.cwd))?.theme ?? THEME_NAME;
  if (ctx.ui.theme.name === desired) return;
  const result = ctx.ui.setTheme(desired);
  if (!result.success) {
    ctx.ui.notify(
      `jardopi-statusline: theme "${desired}" not applied (${result.error ?? "unknown error"})`,
      "warning",
    );
  }
}

// ── live state collection ───────────────────────────────────────────────────

function tildify(cwd: string): string {
  const home = homedir();
  if (cwd === home) return "~";
  return cwd.startsWith(home + sep) ? `~${cwd.slice(home.length)}` : cwd;
}

export interface SessionTotals {
  input: number;
  output: number;
  cacheRead: number;
}

/** Sum assistant-message token usage across session entries (provider-agnostic). */
export function sessionTotals(entries: readonly unknown[]): SessionTotals | undefined {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let seen = false;
  for (const entry of entries) {
    const msg = assistantUsageMessage(entry);
    if (msg === undefined) continue;
    const u = msg.usage;
    if (typeof u["input"] === "number") input += u["input"];
    if (typeof u["output"] === "number") output += u["output"];
    if (typeof u["cacheRead"] === "number") cacheRead += u["cacheRead"];
    seen = true;
  }
  return seen ? { input, output, cacheRead } : undefined;
}

/**
 * Session cost counting only API-billed turns. OAuth (subscription) turns
 * contribute $0; every other turn sums `usage.cost.total`. Read-side filter —
 * persisted usage is never mutated.
 */
export function sessionCost(
  entries: readonly unknown[],
  isOAuth: (provider: string, modelId: string) => boolean,
): number | undefined {
  let cost = 0;
  let seen = false;
  for (const entry of entries) {
    const msg = assistantUsageMessage(entry);
    if (msg === undefined) continue;
    seen = true;
    const provider = msg.record["provider"];
    const model = msg.record["model"];
    if (typeof provider === "string" && typeof model === "string" && isOAuth(provider, model)) {
      continue;
    }
    const usageCost = msg.usage["cost"];
    if (typeof usageCost === "object" && usageCost !== null) {
      const total = (usageCost as Record<string, unknown>)["total"];
      if (typeof total === "number") cost += total;
    }
  }
  return seen ? cost : undefined;
}

/** Narrow a session entry to an assistant message with a usage object. */
function assistantUsageMessage(
  entry: unknown,
): { record: Record<string, unknown>; usage: Record<string, unknown> } | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const record = entry as Record<string, unknown>;
  if (record["type"] !== "message") return undefined;
  const message = record["message"];
  if (typeof message !== "object" || message === null) return undefined;
  const msg = message as Record<string, unknown>;
  if (msg["role"] !== "assistant") return undefined;
  const usage = msg["usage"];
  if (typeof usage !== "object" || usage === null) return undefined;
  return { record: msg, usage: usage as Record<string, unknown> };
}

/** Main-agent tokens/sec from a streaming assistant message vs its request-start timestamp. */
export function computeTps(message: unknown, now: number): number | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const m = message as Record<string, unknown>;
  const usage = m["usage"];
  const ts = m["timestamp"];
  if (typeof usage !== "object" || usage === null || typeof ts !== "number") return undefined;
  const output = (usage as Record<string, unknown>)["output"];
  if (typeof output !== "number") return undefined;
  const seconds = (now - ts) / 1000;
  if (seconds <= 0) return undefined;
  return output / seconds;
}

/** Latest `custom` entry data for a customType, or undefined. */
function latestCustomData(
  entries: readonly unknown[],
  customType: string,
): Record<string, unknown> | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "custom" || record["customType"] !== customType) continue;
    const data = record["data"];
    return typeof data === "object" && data !== null
      ? (data as Record<string, unknown>)
      : undefined;
  }
  return undefined;
}

/** /fuckit bypass state (T-066 `jardopi.fuckit` contract: `{ bypass }`). */
export function readFuckit(entries: readonly unknown[]): boolean {
  return latestCustomData(entries, "jardopi.fuckit")?.["bypass"] === true;
}

/** Ultracode mode (T-079 `jardopi.ultracode` contract: `{ on }`). */
export function readUltracode(entries: readonly unknown[]): boolean {
  return latestCustomData(entries, "jardopi.ultracode")?.["on"] === true;
}

/**
 * The agent the session is acting as (T-086 `jardopi.subagents.active` contract:
 * `{ name }`, written by jardopi-subagents on `/agents` "use"). Undefined when
 * unset — the HUD then shows no active-agent span. Once an agent is selected
 * (including the neutral `general`) it is surfaced (T-090).
 */
export function readActiveAgent(entries: readonly unknown[]): string | undefined {
  const name = latestCustomData(entries, "jardopi.subagents.active")?.["name"];
  return typeof name === "string" && name !== "" ? name : undefined;
}

/**
 * Subagent `tokensLast10s` from the latest `jardopi.subagents.usage` heartbeat
 * (T-067 contract). Undefined when zero, missing, or the latest entry is a
 * completion record (no live rate).
 */
export function readSubagentTps(entries: readonly unknown[]): number | undefined {
  const data = latestCustomData(entries, "jardopi.subagents.usage");
  if (data === undefined) return undefined;
  const tokens = data["tokensLast10s"];
  if (typeof tokens !== "number" || tokens <= 0) return undefined;
  const active = data["active"];
  if (typeof active === "number" && active <= 0) return undefined;
  return tokens;
}

/** Restore the current effort from the latest `thinking_level_change` entry. */
export function readThinkingLevel(entries: readonly unknown[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "thinking_level_change") continue;
    const level = record["thinkingLevel"];
    return typeof level === "string" ? level : undefined;
  }
  return undefined;
}

function readActiveGoal(entries: readonly unknown[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "custom" || record["customType"] !== "jardopi.goal") continue;
    const data = record["data"];
    if (typeof data === "object" && data !== null && "goal" in data) {
      const goal = (data as { goal: unknown }).goal;
      if (typeof goal === "object" && goal !== null && "text" in goal) {
        return String((goal as { text: unknown }).text);
      }
    }
    return undefined;
  }
  return undefined;
}

async function gitStatus(
  pi: ExtensionAPI,
  cwd: string,
): Promise<{ branch?: string; unpushed?: number }> {
  try {
    const branchResult = await pi.exec("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], {
      timeout: 2000,
    });
    if (branchResult.code !== 0) return {};
    const branch = branchResult.stdout.trim();
    const countResult = await pi.exec("git", ["-C", cwd, "rev-list", "--count", "@{u}..HEAD"], {
      timeout: 2000,
    });
    const unpushed =
      countResult.code === 0 ? Number.parseInt(countResult.stdout.trim(), 10) : Number.NaN;
    return Number.isNaN(unpushed) ? { branch } : { branch, unpushed };
  } catch {
    return {};
  }
}

/** Parse `git diff --shortstat` output. Undefined when there are no changes. */
export function parseShortstat(out: string): DiffStat | undefined {
  const files = /(\d+) files? changed/.exec(out);
  if (files === null) return undefined;
  const insertions = /(\d+) insertions?\(\+\)/.exec(out);
  const deletions = /(\d+) deletions?\(-\)/.exec(out);
  return {
    files: Number.parseInt(files[1] ?? "0", 10),
    insertions: insertions !== null ? Number.parseInt(insertions[1] ?? "0", 10) : 0,
    deletions: deletions !== null ? Number.parseInt(deletions[1] ?? "0", 10) : 0,
  };
}

const DIFF_TTL_MS = 5_000;
let diffCache: { fetchedAt: number; cwd: string; diff: DiffStat | undefined } | undefined;

/** Drop the cached diff (tests). */
export function clearDiffCache(): void {
  diffCache = undefined;
}

async function gitDiffStat(
  pi: ExtensionAPI,
  cwd: string,
  now: number,
): Promise<DiffStat | undefined> {
  const cached = diffCache;
  if (cached !== undefined && cached.cwd === cwd && now - cached.fetchedAt < DIFF_TTL_MS) {
    return cached.diff;
  }
  let diff: DiffStat | undefined;
  try {
    const result = await pi.exec("git", ["-C", cwd, "diff", "--shortstat", "HEAD"], {
      timeout: 2000,
    });
    diff = result.code === 0 ? parseShortstat(result.stdout) : undefined;
  } catch {
    diff = undefined;
  }
  diffCache = { fetchedAt: now, cwd, diff };
  return diff;
}

interface LiveInputs {
  now: number;
  effort?: string;
  liveTps?: number;
}

async function buildState(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  live: LiveInputs,
): Promise<HudState> {
  const modelName = typeof ctx.model?.name === "string" ? ctx.model.name : "model";

  const usage: Array<{ label: string; icon: string; usage: ProviderUsage }> = [];
  for (const provider of PROVIDERS) {
    const providerUsage = await getUsage(provider.id);
    if (providerUsage !== undefined) {
      usage.push({ label: provider.label, icon: provider.icon, usage: providerUsage });
    }
  }

  const git = await gitStatus(pi, ctx.cwd);
  const diff = await gitDiffStat(pi, ctx.cwd, live.now);
  const entries = ctx.sessionManager.getEntries();
  const totals = sessionTotals(entries);
  const isOAuth = (provider: string, modelId: string): boolean => {
    const model = ctx.modelRegistry.find(provider, modelId);
    return model !== undefined && ctx.modelRegistry.isUsingOAuth(model);
  };
  const costUsd = sessionCost(entries, isOAuth);
  const goal = readActiveGoal(entries);
  const activeAgent = readActiveAgent(entries);
  const subagentTps = readSubagentTps(entries);
  const contextUsage = ctx.getContextUsage();
  const contextPercent =
    contextUsage !== undefined && contextUsage.percent !== null ? contextUsage.percent : undefined;
  const cacheHitPercent =
    totals !== undefined && totals.input + totals.cacheRead > 0
      ? (totals.cacheRead / (totals.input + totals.cacheRead)) * 100
      : undefined;
  const headerTimestamp = ctx.sessionManager.getHeader()?.timestamp;
  const sessionStartMs = headerTimestamp !== undefined ? Date.parse(headerTimestamp) : Number.NaN;

  return {
    modelName,
    profile: activeProfile(ctx.cwd),
    dir: tildify(ctx.cwd),
    usage,
    sys: getSysStats(live.now),
    ...(live.effort !== undefined ? { effort: live.effort } : {}),
    ...(live.liveTps !== undefined ? { tps: live.liveTps } : {}),
    ...(subagentTps !== undefined ? { subagentTps } : {}),
    ...(contextPercent !== undefined ? { contextPercent } : {}),
    ...(totals !== undefined ? { tokensUp: totals.input, tokensDown: totals.output } : {}),
    ...(cacheHitPercent !== undefined ? { cacheHitPercent } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(git.branch !== undefined ? { branch: git.branch } : {}),
    ...(git.unpushed !== undefined ? { unpushed: git.unpushed } : {}),
    ...(diff !== undefined ? { diff } : {}),
    ...(Number.isNaN(sessionStartMs) ? {} : { sessionStartMs }),
    ...(readFuckit(entries) ? { bypass: true } : {}),
    ...(readUltracode(entries) ? { ultracode: true } : {}),
    ...(goal !== undefined ? { goal } : {}),
    ...(activeAgent !== undefined ? { activeAgent } : {}),
  };
}

// ── extension wiring ────────────────────────────────────────────────────────

const REFRESH_INTERVAL_MS = 1_000;
const TPS_THROTTLE_MS = 250;

export default function (pi: ExtensionAPI): void {
  let state: HudState | undefined;
  let requestRender: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let effort: string | undefined;
  let liveTps: number | undefined;
  let lastTpsAt = 0;

  const footerFactory: FooterFactory = (tui, theme) => {
    requestRender = (): void => {
      tui.requestRender();
    };
    return {
      render(width: number): string[] {
        return state === undefined
          ? []
          : clampLines(paint(renderHud(state, Date.now(), width), theme), width);
      },
      invalidate(): void {
        // nothing cached between renders; theme is resolved live
      },
    };
  };

  const refresh = async (ctx: ExtensionContext): Promise<void> => {
    state = await buildState(pi, ctx, {
      now: Date.now(),
      ...(effort !== undefined ? { effort } : {}),
      ...(liveTps !== undefined ? { liveTps } : {}),
    });
    requestRender?.();
  };

  // Lightweight tick: re-sample host stats (1s TTL) and advance the clock /
  // reset countdowns via a fresh render. Never touches git/usage.
  const tick = (): void => {
    if (state !== undefined) state = { ...state, sys: getSysStats() };
    requestRender?.();
  };

  const stopTimer = (): void => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    try {
      installMapleTheme();
    } catch (error) {
      ctx.ui.notify(
        `jardopi-statusline: maple theme install failed (${error instanceof Error ? error.message : String(error)})`,
        "warning",
      );
    }
    applyProfileTheme(ctx);
    effort = readThinkingLevel(ctx.sessionManager.getEntries()) ?? effort;
    ctx.ui.setHeader((_tui, theme) => ({
      render: (width: number): string[] => renderLogo(theme, width),
      invalidate(): void {},
    }));
    ctx.ui.setFooter(footerFactory);
    await refresh(ctx);
    stopTimer();
    timer = setInterval(tick, REFRESH_INTERVAL_MS);
  });

  pi.on("session_shutdown", (_event, _ctx) => {
    stopTimer();
  });

  pi.on("turn_end", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    liveTps = undefined;
    await refresh(ctx);
  });

  pi.on("model_select", async (_event, ctx) => {
    if (ctx.mode === "tui") await refresh(ctx);
  });

  pi.on("thinking_level_select", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    effort = event.level;
    if (state !== undefined) {
      state = { ...state, effort: event.level };
      requestRender?.();
    }
  });

  pi.on("message_update", (event, ctx) => {
    if (ctx.mode !== "tui" || state === undefined) return;
    const now = Date.now();
    if (now - lastTpsAt < TPS_THROTTLE_MS) return;
    lastTpsAt = now;
    const tps = computeTps(event.message, now);
    if (tps !== undefined) liveTps = tps;
    const subagentTps = readSubagentTps(ctx.sessionManager.getEntries());
    state = {
      ...state,
      ...(tps !== undefined ? { tps } : {}),
      ...(subagentTps !== undefined ? { subagentTps } : {}),
    };
    requestRender?.();
  });
}
