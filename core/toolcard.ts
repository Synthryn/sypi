/**
 * jardopi-core/toolcard — the ONE compact tool-result renderer every jardopi
 * tool renders through: a bordered card (core `card`), a one-line summary while
 * collapsed, the full payload behind ctrl+o. Pi exposes no global tool-render
 * hook, so each extension spreads `toolCardRenderers(name, spec)` into its own
 * `registerTool` call; identical chrome across every tool then follows from the
 * single shared assembler here.
 *
 * A tool contributes only what varies — its glyph, hue, header target, one-line
 * summary, and expanded body — as a `ToolCardSpec`. The card chrome, the
 * collapse rule (success is header-only; an error keeps its first line), the
 * duration stamp, the in-flight line, and the ctrl+o hint all live here so no
 * tool can drift. Built-in tools (jardopi-tools) pass a rich per-tool spec; any
 * other tool takes `genericToolCard()` defaults.
 */
import type {
  AgentToolResult,
  Theme,
  ThemeColor,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { EXPAND_HINT, type Fg, linesComponent } from "./card.ts";
import { card } from "./tui/card.ts";
import { boundTheme } from "./tui/span.ts";

// ── shared glyphs ────────────────────────────────────────────────────────────

/** Left gutter on the single in-flight line (matches the subagents widget). */
const GUTTER = "┊";
/** In-flight mark: nf-fa-circle-o. */
const RUNNING = "";
/** Settled marks: nf-fa-check / nf-fa-times. */
const OK = "";
const FAIL = "";

/** Footer hint shown on a collapsed card that has more behind ctrl+o. */
export const HINT = EXPAND_HINT;

// ── duration (stamped on Pi's shared per-row renderer state) ──────────────────

/** `0.3s` under a minute; `1m04s` beyond. */
export function formatDuration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.floor((ms % 60_000) / 1000);
  return `${mins}m${String(secs).padStart(2, "0")}s`;
}

/** The duration slots this renderer stamps on Pi's shared per-row `ctx.state`. */
interface DurationState {
  startedAt?: number;
  durationMs?: number;
}

function asDurationState(state: unknown): DurationState | undefined {
  return typeof state === "object" && state !== null ? (state as DurationState) : undefined;
}

/** Stamp the execution start on the shared renderer state; first call wins. */
export function stampStart(state: unknown, now: number = Date.now()): void {
  const slot = asDurationState(state);
  if (slot !== undefined && slot.startedAt === undefined) slot.startedAt = now;
}

/** Freeze and read the call duration once settled; undefined if never stamped. */
export function readDurationMs(state: unknown, now: number = Date.now()): number | undefined {
  const slot = asDurationState(state);
  if (slot === undefined) return undefined;
  if (slot.durationMs === undefined && slot.startedAt !== undefined) {
    slot.durationMs = Math.max(0, now - slot.startedAt);
  }
  return slot.durationMs;
}

// ── result extraction ─────────────────────────────────────────────────────────

/** First text block of a settled tool result (empty string when none). */
export function resultText(result: AgentToolResult<unknown>): string {
  for (const block of result.content) {
    if (block.type === "text") return block.text;
  }
  return "";
}

/** The `diff` string an edit/write tool stashes on `result.details`, if any. */
export function resultDiff(result: AgentToolResult<unknown>): string | undefined {
  const details = result.details;
  if (typeof details !== "object" || details === null) return undefined;
  const diff = (details as Record<string, unknown>)["diff"];
  return typeof diff === "string" ? diff : undefined;
}

/** Read a string field off an unknown args object (undefined when absent or
 * not a string). The building block for a spec's `target`. */
export function strArg(args: unknown, key: string): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

// ── spec: the only per-tool variation ────────────────────────────────────────

/** The settled result a spec's callbacks read. */
export interface ResultView {
  text: string;
  diff: string | undefined;
  isError: boolean;
}

/**
 * What one tool contributes to its card. Everything else (chrome, collapse
 * rule, duration, hint) is fixed by the assembler so no tool drifts.
 */
export interface ToolCardSpec {
  /** Nerd Font glyph before the name; "" for no glyph. */
  readonly icon: string;
  /** Theme token that hues the name/glyph label. */
  readonly color: ThemeColor;
  /** Name padding for column alignment across a tool family (0 = none). */
  readonly nameWidth: number;
  /** Header target after the name (path/command/pattern); "" to omit. */
  readonly target: (args: unknown) => string;
  /** One-line coloured result summary shown after the arrow. */
  readonly summarize: (view: ResultView, fg: Fg) => string;
  /** Full body lines shown when expanded (ctrl+o). */
  readonly expand: (view: ResultView, target: string, width: number, fg: Fg) => string[];
}

// ── generic defaults (any non-built-in tool) ─────────────────────────────────

function nonEmptyLineCount(text: string): number {
  const trimmed = text.trim();
  if (trimmed === "") return 0;
  return trimmed.split("\n").filter((l) => l.trim() !== "").length;
}

/** Default target: none. A tool with a meaningful arg overrides this. */
function defaultTarget(): string {
  return "";
}

/** Default summary: error's first line in red; otherwise a line count. */
function defaultSummarize(view: ResultView, fg: Fg): string {
  if (view.isError) return fg("error", view.text.split("\n")[0]?.trim() || "error");
  const n = nonEmptyLineCount(view.text);
  if (n === 0) return fg("success", "done");
  return fg("success", `${n} ${n === 1 ? "line" : "lines"}`);
}

/** Default expanded body: the full text, one styled line each. */
function defaultExpand(view: ResultView, _target: string, _width: number, fg: Fg): string[] {
  if (view.text.trim() === "") return [];
  return view.text
    .replace(/\s+$/, "")
    .split("\n")
    .map((line) => fg("toolOutput", line));
}

/**
 * A spec for any tool that has no special payload: no glyph, a calm read-family
 * hue, no header target, line-count summary, full-text expansion. Override any
 * field to specialise while keeping the shared chrome.
 */
export function genericToolCard(over: Partial<ToolCardSpec> = {}): ToolCardSpec {
  return {
    icon: over.icon ?? "",
    color: over.color ?? "mdQuote",
    nameWidth: over.nameWidth ?? 0,
    target: over.target ?? defaultTarget,
    summarize: over.summarize ?? defaultSummarize,
    expand: over.expand ?? defaultExpand,
  };
}

// ── card assembly ─────────────────────────────────────────────────────────────

/** Fully-resolved inputs for one settled card. */
export interface CardInput {
  text: string;
  diff: string | undefined;
  target: string;
  isError: boolean;
  expanded: boolean;
  durationMs: number | undefined;
}

/** The label span: `<glyph> <name>` (glyph omitted when the spec has none). */
function label(name: string, spec: ToolCardSpec, fg: Fg): string {
  const icon = spec.icon === "" ? "" : `${spec.icon} `;
  return fg(spec.color, `${icon}${name.padEnd(spec.nameWidth)}`);
}

/** The bordered card for one settled tool call. */
export function renderToolCard(
  name: string,
  spec: ToolCardSpec,
  input: CardInput,
  width: number,
  fg: Fg,
): string[] {
  const mark = input.isError ? fg("error", FAIL) : fg("success", OK);
  const target = input.target === "" ? "" : `${fg("dim", input.target)} `;
  const view: ResultView = { text: input.text, diff: input.diff, isError: input.isError };
  const summary = spec.summarize(view, fg);
  const duration =
    input.durationMs === undefined ? "" : ` ${fg("dim", `· ${formatDuration(input.durationMs)}`)}`;
  const header = `${label(name, spec, fg)} ${mark} ${target}${fg("dim", "→")} ${summary}${duration}`;
  const full = spec.expand(view, input.target, width, fg);
  const collapsed: string[] = [];
  if (input.isError) {
    const detail = input.text.split("\n").find((l) => l.trim() !== "");
    if (detail !== undefined) collapsed.push(fg("error", detail.trim()));
  }
  const more = full.length > (input.isError ? 1 : collapsed.length);
  return card({
    title: header,
    body: input.expanded ? full : collapsed,
    // exactOptionalPropertyTypes: omit `hint` entirely rather than pass undefined.
    ...(!input.expanded && more ? { hint: HINT } : {}),
    fg,
  })(width);
}

/** The single dim in-flight line shown while a call has no settled result. */
export function renderCallLine(name: string, spec: ToolCardSpec, target: string, fg: Fg): string {
  const targetPart = target === "" ? "" : `${fg("dim", target)} `;
  return `${fg("dim", GUTTER)} ${fg("dim", RUNNING)} ${label(name, spec, fg)} ${targetPart}${fg("dim", "→ …")}`;
}

// ── registration ─────────────────────────────────────────────────────────────

/** The render-context fields the renderer reads (structural: the full
 * ToolRenderContext is not root-exported). `state` is Pi's shared per-row
 * renderer state, used for the duration stamp. */
export interface ToolRenderCtx {
  args: unknown;
  isError: boolean;
  isPartial: boolean;
  executionStarted: boolean;
  state: unknown;
}

/** The render surface to spread into a `registerTool` call. */
export interface ToolCardRenderers {
  renderShell: "self";
  renderCall: (args: unknown, theme: Theme, ctx: ToolRenderCtx) => Component;
  renderResult: (
    result: AgentToolResult<unknown>,
    options: ToolRenderResultOptions,
    theme: Theme,
    ctx: ToolRenderCtx,
  ) => Component;
}

/**
 * Build the `renderShell`/`renderCall`/`renderResult` triple for one tool.
 * Spread it into `pi.registerTool({ ...def, ...toolCardRenderers(name, spec) })`;
 * execute/schema/prompt are inherited untouched, so the model surface and its
 * token cost are unchanged — only the TUI block becomes the shared card.
 */
export function toolCardRenderers(name: string, spec: ToolCardSpec): ToolCardRenderers {
  return {
    renderShell: "self",
    renderCall: (args: unknown, theme: Theme, ctx: ToolRenderCtx): Component => {
      const fg: Fg = boundTheme(theme).fg;
      // First execution render stamps the start on the shared row state.
      if (ctx.isPartial && ctx.executionStarted) stampStart(ctx.state);
      if (!ctx.isPartial) return linesComponent(() => []);
      return linesComponent(() => [renderCallLine(name, spec, spec.target(args), fg)]);
    },
    renderResult: (
      result: AgentToolResult<unknown>,
      options: ToolRenderResultOptions,
      theme: Theme,
      ctx: ToolRenderCtx,
    ): Component => {
      // Streaming/partial results stay collapsed behind the in-flight line.
      if (options.isPartial) return linesComponent(() => []);
      const fg: Fg = boundTheme(theme).fg;
      const input: CardInput = {
        text: resultText(result),
        diff: resultDiff(result),
        target: spec.target(ctx.args),
        isError: ctx.isError,
        expanded: options.expanded,
        durationMs: readDurationMs(ctx.state),
      };
      return linesComponent((w) => renderToolCard(name, spec, input, w, fg));
    },
  };
}
