import { visibleWidth, wrapTextWithAnsi, type Component } from "@synthryn/sypi-tui";
import type { AgentToolResult, ToolRenderResultOptions } from "../extensions/types.ts";
import type { Theme, ThemeColor } from "../../modes/interactive/theme/theme.ts";
import { keyText } from "../../modes/interactive/components/keybinding-hints.ts";
import {
  type ActivityService,
  formatDuration,
  toolActivity,
  type ActivityDeclaration,
} from "./activity.ts";
import { frameCard } from "./card.ts";
import { tuiComponent } from "./component.ts";
import { bindTheme, type BoundTheme } from "./span.ts";

const GUTTER = "┊";
const RUNNING = "";
const OK = "";
const FAIL = "";
const TOOL_SECTION_MAX_WIDTH = 120;
const TOOL_SECTION_MIN_WIDTH = 20;

/**
 * Resolved per render so a rebound expand key is advertised instead of the default.
 * A host that never installed the coding-agent keybindings leaves the action unbound,
 * and an empty hint would read as a card with nothing more to show — hence the default.
 */
export function toolCardExpandHint(): string {
  const key = keyText("app.tools.expand");
  return `${key === "" ? "ctrl+o" : key} expand`;
}

interface DurationState {
  startedAt?: number;
  durationMs?: number;
  activityId?: string;
}

function durationState(state: unknown): DurationState | undefined {
  return typeof state === "object" && state !== null ? (state as DurationState) : undefined;
}

export function stampToolCardStart(state: unknown, now: number = Date.now()): void {
  const slot = durationState(state);
  if (slot !== undefined && slot.startedAt === undefined) slot.startedAt = now;
}

export function readToolCardDuration(state: unknown, now: number = Date.now()): number | undefined {
  const slot = durationState(state);
  if (slot === undefined) return undefined;
  if (slot.durationMs === undefined && slot.startedAt !== undefined) {
    slot.durationMs = Math.max(0, now - slot.startedAt);
  }
  return slot.durationMs;
}

export interface ToolCardResultView {
  readonly text: string;
  readonly diff: string | undefined;
  readonly details: unknown;
  readonly isError: boolean;
}

export interface ToolCardSpec {
  readonly icon: string;
  readonly color: ThemeColor;
  readonly nameWidth: number;
  readonly alwaysShowExpandHint?: boolean;
  readonly target: (args: unknown) => string;
  readonly summarize: (view: ToolCardResultView, theme: BoundTheme) => string;
  readonly collapse?: (
    view: ToolCardResultView,
    target: string,
    width: number,
    theme: BoundTheme,
  ) => string[];
  readonly expand: (
    view: ToolCardResultView,
    target: string,
    width: number,
    theme: BoundTheme,
  ) => string[];
  readonly activity?: ActivityDeclaration;
}

function lineCount(text: string): number {
  const trimmed = text.trim();
  return trimmed === "" ? 0 : trimmed.split("\n").filter((line) => line.trim() !== "").length;
}

/** Read a string argument from an extension tool call without trusting its schema. */
export function strArg(args: unknown, key: string): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

export function genericToolCard(overrides: Partial<ToolCardSpec> = {}): ToolCardSpec {
  return {
    icon: overrides.icon ?? "",
    color: overrides.color ?? "mdQuote",
    nameWidth: overrides.nameWidth ?? 0,
    ...(overrides.alwaysShowExpandHint === undefined
      ? {}
      : { alwaysShowExpandHint: overrides.alwaysShowExpandHint }),
    target: overrides.target ?? (() => ""),
    summarize:
      overrides.summarize ??
      ((view, theme) => {
        if (view.isError) return theme.fg("error", view.text.split("\n")[0]?.trim() || "error");
        const count = lineCount(view.text);
        if (count === 0) return theme.fg("success", "done");
        return theme.fg("success", `${count} ${count === 1 ? "line" : "lines"}`);
      }),
    ...(overrides.collapse === undefined ? {} : { collapse: overrides.collapse }),
    expand:
      overrides.expand ??
      ((view, _target, _width, theme) =>
        view.text.trim() === ""
          ? []
          : view.text
              .replace(/\s+$/, "")
              .split("\n")
              .map((line) => theme.fg("toolOutput", line))),
    ...(overrides.activity === undefined ? {} : { activity: overrides.activity }),
  };
}

/** Show one useful line for tools without a specialized compact renderer. */
export function genericToolResultPreview(
  view: ToolCardResultView,
  _target: string,
  _width: number,
  theme: BoundTheme,
): string[] {
  const firstLine = view.text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");
  return firstLine === undefined ? [] : [theme.fg("toolOutput", firstLine)];
}

export interface ToolCardInput {
  readonly text: string;
  readonly diff: string | undefined;
  readonly details?: unknown;
  readonly target: string;
  readonly isError: boolean;
  readonly expanded: boolean;
  readonly durationMs: number | undefined;
}

function label(name: string, spec: ToolCardSpec, theme: BoundTheme): string {
  const icon = spec.icon === "" ? "" : `${spec.icon} `;
  return theme.fg(spec.color, `${icon}${name.padEnd(spec.nameWidth)}`);
}

function sectionWidth(header: string, body: readonly string[], viewportWidth: number): number {
  const naturalWidth = Math.max(
    TOOL_SECTION_MIN_WIDTH,
    visibleWidth(header) + 6,
    ...body.map((line) => visibleWidth(line) + 4),
  );
  return Math.min(Math.max(1, Math.floor(viewportWidth)), TOOL_SECTION_MAX_WIDTH, naturalWidth);
}

function sectionLines(
  header: string,
  body: readonly string[],
  viewportWidth: number,
  color: ThemeColor,
  theme: BoundTheme,
  hint?: string,
): string[] {
  const width = sectionWidth(header, body, viewportWidth);
  const innerWidth = Math.max(1, width - 4);
  const wrappedBody = body.flatMap((line) => wrapTextWithAnsi(line, innerWidth));
  return frameCard(header, wrappedBody, hint, width, (_foreground, text) => theme.fg(color, text));
}

export function renderToolCard(
  name: string,
  spec: ToolCardSpec,
  input: ToolCardInput,
  width: number,
  theme: BoundTheme,
): string[] {
  const mark = input.isError ? theme.fg("error", FAIL) : theme.fg("success", OK);
  const target = input.target === "" ? "" : `${theme.fg("dim", input.target)} `;
  const view = {
    text: input.text,
    diff: input.diff,
    details: input.details,
    isError: input.isError,
  };
  const duration =
    input.durationMs === undefined
      ? ""
      : ` ${theme.fg("dim", `· ${formatDuration(input.durationMs)}`)}`;
  const header = `${label(name, spec, theme)} ${mark} ${target}${theme.fg("dim", "→")} ${spec.summarize(view, theme)}${duration}`;
  const full = spec.expand(view, input.target, width, theme);
  const collapsed = spec.collapse?.(view, input.target, width, theme) ?? [];
  if (input.isError) {
    const detail = input.text.split("\n").find((line) => line.trim() !== "");
    if (detail !== undefined) collapsed.push(theme.fg("error", detail.trim()));
  }
  const body = input.expanded ? full : collapsed;
  const more =
    full.length > (input.isError ? 1 : collapsed.length) ||
    (spec.alwaysShowExpandHint === true && body.length > 0);
  const section = sectionLines(
    header,
    body,
    width,
    input.isError ? "error" : spec.color,
    theme,
    !input.expanded && more ? toolCardExpandHint() : undefined,
  );
  return section;
}

export function renderToolCallLine(
  name: string,
  spec: ToolCardSpec,
  target: string,
  theme: BoundTheme,
): string {
  const targetText = target === "" ? "" : `${theme.fg("dim", target)} `;
  return `${theme.fg("dim", GUTTER)} ${theme.fg("dim", RUNNING)} ${label(name, spec, theme)} ${targetText}${theme.fg("dim", "→ …")}`;
}

export interface ToolCardRenderContext {
  readonly args: unknown;
  readonly isError: boolean;
  readonly isPartial: boolean;
  readonly executionStarted: boolean;
  readonly state: unknown;
}

export interface ToolCardRenderers {
  readonly renderShell: "self";
  readonly renderCall: (args: unknown, theme: Theme, context: ToolCardRenderContext) => Component;
  readonly renderResult: (
    result: AgentToolResult<unknown>,
    options: ToolRenderResultOptions,
    theme: Theme,
    context: ToolCardRenderContext,
  ) => Component;
}

function resultText(result: AgentToolResult<unknown>): string {
  for (const block of result.content) if (block.type === "text") return block.text;
  return "";
}

function resultDiff(result: AgentToolResult<unknown>): string | undefined {
  const details = result.details;
  if (typeof details !== "object" || details === null) return undefined;
  const diff = (details as Record<string, unknown>)["diff"];
  return typeof diff === "string" ? diff : undefined;
}

function reportActivity(
  name: string,
  args: unknown,
  state: unknown,
  activity: ActivityService,
): void {
  const slot = durationState(state);
  if (slot === undefined) return;
  if (slot.activityId !== undefined) {
    activity.update(slot.activityId, args);
    return;
  }
  if (activity.begin(name, name, args)) slot.activityId = name;
}

function endActivity(state: unknown, activity: ActivityService): void {
  const slot = durationState(state);
  if (slot?.activityId === undefined) return;
  activity.end(slot.activityId);
  delete slot.activityId;
}

export function toolCardRenderers(
  name: string,
  spec: ToolCardSpec,
  activity: ActivityService = toolActivity,
): ToolCardRenderers {
  if (spec.activity !== undefined) activity.declare(name, spec.activity);
  return {
    renderShell: "self",
    renderCall: (args, rawTheme, context) => {
      const theme = bindTheme(rawTheme);
      if (context.isPartial && context.executionStarted) stampToolCardStart(context.state);
      if (!context.isPartial) return tuiComponent({ render: () => [] });
      reportActivity(name, args, context.state, activity);
      return tuiComponent({
        render: (width) =>
          sectionLines(
            `${label(name, spec, theme)} ${theme.fg("dim", "running")}`,
            [renderToolCallLine(name, spec, spec.target(args), theme)],
            width,
            spec.color,
            theme,
          ),
      });
    },
    renderResult: (result, options, rawTheme, context) => {
      if (options.isPartial) return tuiComponent({ render: () => [] });
      endActivity(context.state, activity);
      const theme = bindTheme(rawTheme);
      return tuiComponent({
        render: (width) =>
          renderToolCard(
            name,
            spec,
            {
              text: resultText(result),
              diff: resultDiff(result),
              details: result.details,
              target: spec.target(context.args),
              isError: context.isError,
              expanded: options.expanded,
              durationMs: readToolCardDuration(context.state),
            },
            width,
            theme,
          ),
      });
    },
  };
}
