import type { ReplayConfig, ReplayTone } from "../../config/domains/replay.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { maskForDisplay } from "../../redaction.ts";
import type { ClientState } from "../../state/client-store.ts";
import type { Theme } from "../../theme/tokens.ts";
import { parseCall, summarize } from "../tool-cards/model.ts";
import { joinBlocks } from "../transcript/failure.ts";
import type { EventKind, TimelineEvent } from "./model.ts";

const ASCII_ONLY = /^[\x20-\x7e]*$/u;

/** `glyph`, or `fallback` when ASCII mode is on and the configured glyph is not ASCII. */
export const asciiGlyph = (glyph: string, ascii: boolean, fallback: string): string =>
  ascii && !ASCII_ONLY.test(glyph) ? fallback : glyph;

/** Static class names, so the stylesheet scan finds every colour a tone can name. */
export const TONE_CLASS: Readonly<Record<ReplayTone, string>> = {
  accent: "text-primary",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
  subtle: "text-subtle",
  ink: "text-ink",
};

export const toneOf = (config: ReplayConfig, kind: EventKind): string =>
  TONE_CLASS[config.tones[kind]];

/** The name of a kind in the filter row. */
export function kindName(config: ReplayConfig, kind: EventKind): string {
  return {
    message: config.kindMessage,
    tool: config.kindTool,
    edit: config.kindEdit,
    approval: config.kindApproval,
    error: config.kindError,
  }[kind];
}

/** The chords that toggle a kind, as its setting holds them. */
export function kindChords(config: ReplayConfig, kind: EventKind): string {
  return {
    message: config.keyMessages,
    tool: config.keyTools,
    edit: config.keyEdits,
    approval: config.keyApprovals,
    error: config.keyErrors,
  }[kind];
}

/** The glyph in front of an event: a tool's own icon, or the theme's for everything else. */
export function iconOf(event: TimelineEvent, theme: Theme, config: SypiConfig): string {
  if (event.kind === "error") return theme.icons.danger;
  if (event.kind === "approval") return theme.icons.warning;
  if (event.kind === "message") {
    return event.role === "user"
      ? theme.icons.user
      : event.role === "assistant"
        ? theme.icons.assistant
        : theme.icons.info;
  }
  const own = config.tools.icons[event.tool ?? "other"];
  return own === "" ? theme.icons.tool : asciiGlyph(own, config.appearance.ascii, theme.icons.tool);
}

const firstLine = (text: string): string =>
  text
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "";

const cut = (text: string, max: number, ascii: boolean): string =>
  text.length > max
    ? ascii
      ? `${text.slice(0, Math.max(0, max - 3))}...`
      : `${text.slice(0, max - 1)}\u2026`
    : text;

/** The one line a row shows for the event. */
export function titleOf(state: ClientState, event: TimelineEvent, config: SypiConfig): string {
  const t = config.replay;
  const ascii = config.appearance.ascii;
  if (event.kind === "approval") {
    const prompt = state.entities.approvals[event.approvalId ?? ""]?.prompt ?? "";
    return `${t.approvalTitle} ${maskForDisplay(cut(firstLine(prompt), t.previewChars, ascii), config)}`.trim();
  }
  const call = state.entities.toolCalls[event.toolCallId ?? ""];
  if (call !== undefined && event.tool !== undefined) {
    const heading = config.tools.titles[event.tool] || call.name;
    const line = summarize(event.tool, parseCall(call.name, call.input), config.tools.summaryKeys);
    return maskForDisplay(
      `${heading} ${cut(firstLine(line), t.previewChars, ascii)}`.trim(),
      config,
    );
  }
  if (event.kind === "error") {
    const reason = state.entities.messages[event.messageId]?.failure?.reason ?? "";
    return `${t.errorTitle} ${cut(firstLine(reason), t.previewChars, ascii)}`.trim();
  }
  const text = firstLine(joinBlocks(state, event.messageId));
  const label = event.role === "user" ? t.userTitle : t.assistantTitle;
  return `${label}  ${text === "" ? t.noText : maskForDisplay(cut(text, t.previewChars, ascii), config)}`;
}
