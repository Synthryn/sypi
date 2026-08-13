/**
 * sypi-statusline/hud-types — the HUD's shared vocabulary: the state a render
 * pass consumes, the span/segment shapes it emits, and the glyph set both sides
 * name. No rendering lives here, so every other statusline module can depend on
 * this without depending on the renderer.
 */
import type { ExtensionUIContext, Theme, ThemeColor } from "../../../extension-api.ts";
import type { TPS_NONE } from "./tempo.ts";
import type { Thresholds, UsageReading } from "./usage.ts";
import type { SessionMode } from "../../session-mode.ts";

export type FooterFactory = NonNullable<Parameters<ExtensionUIContext["setFooter"]>[0]>;
/** A background token name (`ThemeBg` is not re-exported, so derive it from Theme.bg). */
export type ThemeBgToken = Parameters<Theme["bg"]>[0];
/**
 * The host theme slice the pure renderer needs (fake-able in tests). `bg`
 * is optional: without it, chip backgrounds degrade to color-only segments.
 */
export type HudStyle = Pick<Parameters<FooterFactory>[1], "fg"> &
  Partial<Pick<Parameters<FooterFactory>[1], "bg">>;

export type HudAction = "model" | "effort" | "profile" | "plan" | "context" | "usage";

/** One colored fragment of a statusline line (optional chip background). */
export interface Span {
  color: ThemeColor;
  text: string;
  bg?: ThemeBgToken;
  /** Optional pointer action attached to this exact visible text span. */
  action?: HudAction;
}

/** One footer segment: spans plus whether width degradation may drop it. */
export interface Segment {
  spans: Span[];
  /** Sticky segments identify user-important readings for any future degradation. */
  sticky?: boolean;
}

/**
 * Named HUD prefixes. The primary symbols stay in the Unicode symbol blocks so
 * a terminal without Nerd Font support still gets a meaningful marker.
 */
export const ICONS = {
  branch: "⎇",
  elapsed: "◷",
  reset: "",
  effort: "",
  modeNormal: "\u{f4ad}", // fa-comment-alt - normal message mode
  modePlan: "\u{f023}", // fa-lock - plan mode
  modeAuto: "\u{f135}", // fa-rocket - automatic mode
  warning: "",
  debug: "\u{f188}", // fa bug - debug probes
  context: "◔",
  cache: "",
  ultra: "",
  agent: "",
  profile: "◎",
  claude: "",
  openai: "",
  grok: "",
  working: "\u{f111}",
  // enhancement pack (FontAwesome private-use glyphs; NF-patched terminal).
  latency: "\u{f1da}", // fa history - last-turn latency
  gauge: "\u{f012}", // fa signal - usage-limit peak pill
  follow: "\u{f05b}", // fa crosshairs - file:line the agent is touching
  egress: "\u{f0ac}", // fa globe - egress-ledger host count
  cost: "\u{f155}", // fa dollar - session spend
  tokensUp: "\u{f062}", // fa arrow-up - prompt tokens
  tokensDown: "\u{f063}", // fa arrow-down - output tokens
  directory: "\u{f07b}", // fa folder - working directory
  tps: "\u{f144}", // fa play-circle - generation speed
  tempo: "\u{f017}", // fa clock - response tempo
  goal: "\u{f140}", // fa bullseye - active goal
} as const;

export type StatuslineIconName = keyof typeof ICONS;

export interface DiffStat {
  files: number;
  insertions: number;
  deletions: number;
}

/** egress-ledger reading: distinct-host count + the freshly-seen host to flag. */
export interface EgressReading {
  /** Distinct hosts touched this session. */
  count: number;
  /** The most-recently-touched host, present ONLY when it was first-seen (flag it). */
  newHost?: string;
}

/** tempo reading for the HUD: TTFT (ms) + gated gen-speed (`—` when unavailable). */
export interface HudTempo {
  ttftMs?: number;
  tps: number | typeof TPS_NONE;
}

export interface HudState {
  modelName: string;
  /** Provider icon shown before the model name (when the provider is known). */
  modelIcon?: string;
  effort?: string;
  contextPercent?: number;
  /** Model context-window size in tokens (the "1.0M" after `context N%`). */
  contextWindow?: number;
  tokensUp?: number;
  tokensDown?: number;
  cacheHitPercent?: number;
  costUsd?: number;
  /** Main-agent tokens/sec over the recent streaming window. */
  tps?: number;
  /** tempo ledger (TTFT + gated gen-speed), shown only when the profile enables it. */
  tempo?: HudTempo;
  /** Subagent tokens/sec (the `(+M)` suffix) — already converted from the heartbeat window. */
  subagentTps?: number;
  profile: string;
  dir?: string;
  branch?: string;
  unpushed?: number;
  diff?: DiffStat;
  /** Session start epoch ms (for the elapsed clock). */
  sessionStartMs?: number;
  goal?: string;
  /** The agent the session is acting as (sypi.subagents.active); omitted for the neutral default. */
  activeAgent?: string;
  /** The subagents footer pill set via ctx.ui.setStatus (read off FooterDataProvider). */
  agentsPill?: string;
  /** One ledger reading per provider that has something to say. */
  usage: UsageReading[];
  /** The session-wide permission bypass is active. */
  bypass?: boolean;
  /** Ultracode mode is active. */
  ultracode?: boolean;
  /** last-turn latency (wall-clock turn_start→turn_end), in ms. */
  lastTurnMs?: number;
  /** show the usage-limit peak pill; the peak itself derives from `usage`. */
  usageLimit?: boolean;
  /** warn/critical thresholds for the usage segments (profile-driven). */
  usageThresholds?: Thresholds;
  /** Age past which a reading renders as stale rather than as current. */
  usageFreshnessMs?: number;
  /** render the context cell as a fill meter (bar) rather than bare `context N%`. */
  contextMeter?: boolean;
  /** warn/critical thresholds for the context meter (profile-driven). */
  contextThresholds?: Thresholds;
  /** follow-in-statusline: the `basename[:line]` the agent is currently touching. */
  follow?: string;
  /** egress ledger: distinct hosts touched this session, first-seen flagged. */
  egress?: EgressReading;
  /** Session-local approval mode selected with Shift+Tab. */
  sessionMode?: SessionMode;
  /** A Convention-A board is open above the footer → render a separator rule. */
  overlayOpen?: boolean;
  /** Profile-ordered segment ids (whitelist; absent = built-in order). */
  order?: readonly string[];
}
