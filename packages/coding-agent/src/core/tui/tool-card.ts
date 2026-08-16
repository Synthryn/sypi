import { visibleWidth, wrapTextWithAnsi, type Component } from "@synthryn/sypi-tui";
import type { AgentToolResult, ToolRenderResultOptions } from "../extensions/types.ts";
import type { Theme, ThemeColor } from "../../modes/interactive/theme/theme.ts";
import {
  type ActivityService,
  formatDuration,
  toolActivity,
  type ActivityDeclaration,
} from "./activity.ts";
import { frameCard } from "./card.ts";
import { tuiComponent } from "./component.ts";
import { bindTheme, type BoundTheme } from "./span.ts";
import { stripAnsi } from "../../utils/ansi.ts";

const GUTTER = "┊";
const RUNNING = "";
const OK = "";
const FAIL = "";
const TOOL_SECTION_MAX_WIDTH = 120;
const TOOL_SECTION_MIN_WIDTH = 20;
const COMMAND_ICON = "";
const TOOL_ICONS: Readonly<Record<string, string>> = {
  agent: "",
  apply_patch: "",
  ask_user: "",
  bash: "",
  edit: "",
  find: "",
  grep: "",
  ls: "",
  plan: "",
  read: "",
  scratch: "",
  subagent: "",
  write: "",
};
const TOOL_COLORS: Readonly<Record<string, ThemeColor>> = {
  bash: "syntaxKeyword",
  edit: "syntaxType",
  write: "syntaxType",
};

export function toolCardColor(name: string): ThemeColor {
  return TOOL_COLORS[name] ?? "mdQuote";
}

export function toolCardExpandHint(expanded = false): string {
  return expanded ? "click to collapse" : "click to expand";
}

export function normalizeToolCardLines(lines: readonly string[]): string[] {
  const compacted: string[] = [];
  for (const line of lines) {
    const normalized = line.trimEnd();
    if (stripAnsi(normalized).trim() === "") {
      if (compacted.length === 0 || compacted.at(-1) === "") continue;
      compacted.push("");
      continue;
    }
    compacted.push(normalized);
  }
  while (compacted.at(-1) === "") compacted.pop();
  return compacted;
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
  let count = 0;
  let start = 0;
  while (start <= text.length) {
    const separator = text.indexOf("\n", start);
    const end = separator < 0 ? text.length : separator;
    if (text.slice(start, end).trim() !== "") count += 1;
    if (separator < 0) break;
    start = separator + 1;
  }
  return count;
}

function firstNonEmptyLine(text: string): string | undefined {
  let start = 0;
  while (start <= text.length) {
    const separator = text.indexOf("\n", start);
    const end = separator < 0 ? text.length : separator;
    const line = text.slice(start, end).trim();
    if (line !== "") return line;
    if (separator < 0) break;
    start = separator + 1;
  }
  return undefined;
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
  const firstLine = firstNonEmptyLine(view.text);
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

function effectiveSpec(name: string, spec: ToolCardSpec): ToolCardSpec {
  if (spec.icon !== "") return spec;
  return {
    ...spec,
    icon: TOOL_ICONS[name] ?? "",
    nameWidth: Math.max(spec.nameWidth, name.length),
  };
}

export function toolCardCommandLine(
  name: string,
  target: string,
  theme: BoundTheme,
): string | undefined {
  const value = target.replace(/\s+/gu, " ").trim();
  if (value === "") return undefined;
  const prefix = name === "bash" ? "$ " : `${name} `;
  return `${theme.fg("dim", `${COMMAND_ICON} ${prefix}`)}${theme.fg("toolOutput", value)}`;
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
  const normalizedBody = normalizeToolCardLines(body);
  const width = sectionWidth(header, normalizedBody, viewportWidth);
  const innerWidth = Math.max(1, width - 4);
  const wrappedBody = normalizedBody.flatMap((line) => wrapTextWithAnsi(line, innerWidth));
  return frameCard(header, wrappedBody, hint, width, (_foreground, text) => theme.fg(color, text));
}

export function renderToolCard(
  name: string,
  spec: ToolCardSpec,
  input: ToolCardInput,
  width: number,
  theme: BoundTheme,
): string[] {
  const cardSpec = effectiveSpec(name, spec);
  const mark = input.isError ? theme.fg("error", FAIL) : theme.fg("success", OK);
  const view: ToolCardResultView = {
    text: input.text,
    diff: input.diff,
    details: input.details,
    isError: input.isError,
  };
  const duration =
    input.durationMs === undefined
      ? ""
      : ` ${theme.fg("dim", `· ${formatDuration(input.durationMs)}`)}`;
  const header = `${label(name, cardSpec, theme)} ${mark} ${theme.fg("dim", "→")} ${cardSpec.summarize(view, theme)}${duration}`;
  const content = renderToolCardBody(name, cardSpec, input, width, theme);
  const body = content.lines;
  const more = content.expandable;
  const command = toolCardCommandLine(name, input.target, theme);
  const framedBody = command === undefined ? body : [command, ...body];
  const section = sectionLines(
    header,
    framedBody,
    width,
    input.isError ? "error" : cardSpec.color,
    theme,
    more ? toolCardExpandHint(input.expanded) : undefined,
  );
  return section;
}

export interface ToolCardBody {
  readonly lines: string[];
  readonly expandable: boolean;
}

/** Render the renderer-owned content without borders; the host supplies the one card. */
export function renderToolCardBody(
  name: string,
  spec: ToolCardSpec,
  input: ToolCardInput,
  width: number,
  theme: BoundTheme,
): ToolCardBody {
  const cardSpec = effectiveSpec(name, spec);
  const view: ToolCardResultView = {
    text: input.text,
    diff: input.diff,
    details: input.details,
    isError: input.isError,
  };
  const collapsed = [...(cardSpec.collapse?.(view, input.target, width, theme) ?? [])];
  if (input.isError) {
    const detail = firstNonEmptyLine(input.text);
    if (detail !== undefined) collapsed.push(theme.fg("error", detail.trim()));
  }
  if (!input.expanded) {
    const hasOutput = input.text.trim() !== "" || input.diff !== undefined;
    return {
      lines: collapsed,
      expandable: (cardSpec.alwaysShowExpandHint === true && collapsed.length > 0) || hasOutput,
    };
  }

  const full = cardSpec.expand(view, input.target, width, theme);
  return {
    lines: full,
    expandable:
      full.length > collapsed.length || (cardSpec.alwaysShowExpandHint === true && full.length > 0),
  };
}

export type ToolCardStatus = "running" | "done" | "error";

export interface ToolCardFrameOptions {
  readonly color?: ThemeColor;
  readonly durationMs?: number;
  readonly hint?: string;
  readonly summary?: string;
}

/** Frame one complete tool lifecycle. Renderers only provide the body. */
export function renderToolCardFrame(
  name: string,
  target: string,
  status: ToolCardStatus,
  body: readonly string[],
  width: number,
  theme: BoundTheme,
  options: ToolCardFrameOptions = {},
): string[] {
  const spec = effectiveSpec(
    name,
    genericToolCard({ color: options.color ?? toolCardColor(name) }),
  );
  const mark = status === "error" ? FAIL : status === "running" ? RUNNING : OK;
  const markColor = status === "error" ? "error" : status === "running" ? "muted" : "success";
  const duration =
    options.durationMs === undefined
      ? ""
      : ` ${theme.fg("dim", `· ${formatDuration(options.durationMs)}`)}`;
  const receipt =
    options.summary === undefined ? "" : ` ${theme.fg("dim", `· ${options.summary}`)}`;
  const header = `${label(name, spec, theme)} ${theme.fg(markColor, mark)} ${theme.fg("dim", status)}${receipt}${duration}`;
  const command = toolCardCommandLine(name, target, theme);
  const framedBody = command === undefined ? body : [command, ...body];
  return sectionLines(
    header,
    framedBody,
    width,
    status === "error" ? "error" : (options.color ?? toolCardColor(name)),
    theme,
    options.hint,
  );
}

export function renderToolCallLine(
  name: string,
  spec: ToolCardSpec,
  target: string,
  theme: BoundTheme,
): string {
  const cardSpec = effectiveSpec(name, spec);
  const targetLine = toolCardCommandLine(name, target, theme);
  return `${theme.fg("dim", GUTTER)} ${theme.fg("dim", RUNNING)} ${label(name, cardSpec, theme)} ${targetLine ?? theme.fg("dim", "waiting")} ${theme.fg("dim", "→ …")}`;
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
  readonly spec: ToolCardSpec;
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
  const cardSpec = effectiveSpec(name, spec);
  if (cardSpec.activity !== undefined) activity.declare(name, cardSpec.activity);
  return {
    renderShell: "self",
    spec: cardSpec,
    renderCall: (args, rawTheme, context) => {
      const theme = bindTheme(rawTheme);
      if (context.isPartial && context.executionStarted) stampToolCardStart(context.state);
      reportActivity(name, args, context.state, activity);
      return tuiComponent({ render: () => [theme.fg("muted", "working …")] });
    },
    renderResult: (result, options, rawTheme, context) => {
      const theme = bindTheme(rawTheme);
      if (!options.isPartial) endActivity(context.state, activity);
      return tuiComponent({
        render: (width) =>
          renderToolCardBody(
            name,
            cardSpec,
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
          ).lines,
      });
    },
  };
}
