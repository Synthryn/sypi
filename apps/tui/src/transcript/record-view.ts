import {
  Button,
  Card,
  CodeBlock,
  cx,
  Diff,
  Icon,
  Markdown,
  RichText,
  Stack,
  Text,
  type TranscriptRecord,
  type TranscriptRecordRenderContext,
} from "sytui/ui";
import type { UIChild } from "@sytui/jsx";
import { isUnifiedPatch, splitMarkdownBlocks, type MarkdownSegment } from "./markdown-blocks.ts";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";

export type TranscriptRowState = "done" | "queued" | "running" | "stopped" | "failed" | "unknown";

/** Presentation facts for one captured row; status stays in the heading, never in the body. */
export interface TranscriptRow {
  readonly id: string;
  readonly role: "user" | "assistant" | "tool";
  readonly heading: string;
  readonly state: TranscriptRowState;
  readonly content: string;
  /** Reasoning and system notes read quieter than the answer. */
  readonly quiet?: boolean;
  /** Opens the retained original of a tool result. */
  readonly expand?: { readonly label: string; readonly commandId: string };
}

/** Where a copy affordance sends its block: the owning row and the fenced block's position. */
export interface TranscriptRenderOptions {
  readonly columns: number;
  readonly copyCommandId: (rowId: string, index: number) => string;
  readonly copyEnabled: boolean;
}

const STATE_TEXT: Readonly<Record<TranscriptRowState, string>> = {
  done: "",
  queued: "queued",
  running: "running",
  stopped: "stopped",
  failed: "failed",
  unknown: "outcome unknown",
};

const STATE_ICON = {
  done: { name: "check", glyph: "✓", className: "fg-success bold" },
  queued: { name: "info", glyph: "·", className: "fg-muted" },
  running: { name: "play", glyph: "▶", className: "fg-accent bold" },
  stopped: { name: "close", glyph: "■", className: "fg-muted" },
  failed: { name: "error", glyph: "✗", className: "fg-danger bold" },
  unknown: { name: "warning", glyph: "?", className: "fg-muted" },
} as const;

const SPINNER_FRAMES = "◐◓◑◒";
/** Frame advance in milliseconds; the glyph moves whenever the transcript redraws, e.g. per streamed delta. */
const SPINNER_INTERVAL_MS = 160;

/** The current spinner glyph, drawn as text so a status line stays one row. */
function spinnerGlyph(): string {
  const frames = Array.from(SPINNER_FRAMES);
  return frames[Math.floor(Date.now() / SPINNER_INTERVAL_MS) % frames.length] ?? "◐";
}

/** `Card` brings its own gap and padding, so a compact transcript card names its own. */
/** A square one-row action sized to its label, so it sits at the end of a card's header row. */
function cardAction(text: string) {
  return {
    ...ONE_ROW_BUTTON,
    style: {
      layout: {
        ...ONE_ROW_BUTTON.style.layout,
        width: { kind: "cells" as const, value: Array.from(text).length + 2 },
      },
    },
    children: text,
  };
}

const CARD_CLASS = ["col", "gap-0", "px-1", "py-0", "border-border"] as const;
/** Border columns plus horizontal padding, per nested card. */
const CARD_INSET = 4;

/** Records carry identity and body; the renderer recovers the role from the same window. */
export function transcriptRecords(
  rows: readonly TranscriptRow[],
  options: TranscriptRenderOptions,
): {
  readonly records: readonly TranscriptRecord[];
  readonly renderRecord: (
    record: TranscriptRecord,
    context: TranscriptRecordRenderContext,
  ) => UIChild;
} {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    records: rows.map((row) => ({
      id: row.id,
      content: row.content,
      kind: row.role === "assistant" ? "markdown" : "plain",
    })),
    renderRecord(record, context) {
      const row = typeof record.id === "string" ? byId.get(record.id) : undefined;
      return row === undefined
        ? Text({ text: record.content ?? "" })
        : transcriptBlock(row, context.index > 0, options);
    },
  };
}

function stateIcon(state: TranscriptRowState): UIChild {
  const { name, glyph, className } = STATE_ICON[state];
  return state === "running"
    ? Text({ text: spinnerGlyph(), className })
    : Icon({ name, className, cellFallback: Text({ text: glyph, className }) });
}

const STATE_TONE = {
  done: "success",
  queued: "muted",
  running: "accent",
  stopped: "muted",
  failed: "danger",
  unknown: "muted",
} as const;

const FILE_CHANGE = /^(.*) · \+(\d+) \/ -(\d+) · collapsed diff$/u;
const TOOL_OUTCOME = /^Tool result · (.*)$/u;

/** The body of a tool card: the file change as path and counts, or the outcome line. */
function toolDetail(row: TranscriptRow): UIChild | undefined {
  if (row.content.length === 0) return undefined;
  const change = FILE_CHANGE.exec(row.content);
  if (change)
    return RichText({
      label: `${row.heading} change`,
      spans: [
        { text: change[1] ?? "", strong: true },
        { text: "  " },
        { text: `+${change[2]}`, tone: "success", strong: true },
        { text: " " },
        { text: `−${change[3]}`, tone: "danger", strong: true },
        { text: " · collapsed diff", tone: "muted" },
      ],
    });
  const outcome = TOOL_OUTCOME.exec(row.content);
  // The outcome is already the card's state; only unusual detail adds a line of its own.
  if (outcome && ["completed", "cancelled", "failed", "outcome unknown"].includes(outcome[1] ?? ""))
    return undefined;
  return Text({ text: row.content, tone: "muted" });
}

function toolCard(row: TranscriptRow, separated: boolean): UIChild {
  const detail = toolDetail(row);
  const expand = row.expand;
  return Stack({
    direction: "column",
    className: "col",
    children: [
      ...(separated ? [Text({ text: " " })] : []),
      Card({
        elevation: "none",
        radius: "md",
        className: cx(...CARD_CLASS, "bg-surface"),
        label: `${row.heading} tool`,
        children: [
          Stack({
            direction: "row",
            gap: 1,
            className: "row items-center w-full",
            children: [
              Stack({
                direction: "row",
                gap: 1,
                className: "row items-center grow",
                children: [
                  stateIcon(row.state),
                  RichText({
                    label: `${row.heading} status`,
                    selectable: false,
                    spans: [
                      { text: row.heading, strong: true },
                      ...(row.state === "done"
                        ? []
                        : [{ text: ` · ${STATE_TEXT[row.state]}`, tone: STATE_TONE[row.state] }]),
                    ],
                  }),
                ],
              }),
              ...(expand
                ? [
                    Button({
                      label: expand.label,
                      commandId: expand.commandId,
                      variant: "ghost",
                      ...cardAction("Details ›"),
                    }),
                  ]
                : []),
            ],
          }),
          ...(detail ? [detail] : []),
        ],
      }),
    ],
  });
}

const MARKDOWN_THEME = {
  heading: "fg-accent bold",
  link: "fg-accent",
  inlineCode: "fg-accent bg-raised",
  listBullet: "fg-accent",
  quote: "fg-muted italic",
  quoteBorder: "fg-accent",
  hr: "fg-muted",
} as const;

function copyButton(row: TranscriptRow, index: number, options: TranscriptRenderOptions): UIChild {
  return Button({
    label: `Copy block ${index + 1} of ${row.heading}`,
    commandId: options.copyCommandId(row.id, index),
    variant: "ghost",
    disabled: !options.copyEnabled,
    ...cardAction("Copy"),
  });
}

/** A fenced block: language label and copy control over the highlighted body. */
function codeCard(
  row: TranscriptRow,
  segment: Extract<MarkdownSegment, { kind: "code" }>,
  options: TranscriptRenderOptions,
): UIChild {
  const language = segment.language.length === 0 ? "text" : segment.language;
  const columns = Math.max(8, options.columns - CARD_INSET);
  const body = isUnifiedPatch(segment.language, segment.code)
    ? Diff({ source: segment.code, columns, mode: "unified", label: `${language} block` })
    : CodeBlock({
        code: segment.code,
        ...(segment.language.length === 0 ? {} : { language: segment.language }),
        columns,
        wrap: true,
        label: `${language} block`,
        copyCommandId: options.copyCommandId(row.id, segment.index),
      });
  // Code blocks differ in height, and every distinct rounded box is its own graphics image; a
  // square color block keeps the frame inside the terminal's image budget.
  return Stack({
    direction: "column",
    className: cx("col", "px-1", "bg-raised"),
    label: `${language} code`,
    children: [
      Stack({
        direction: "row",
        gap: 1,
        className: "row items-center w-full",
        children: [
          Stack({
            direction: "row",
            className: "row grow",
            children: [Text({ text: language, tone: "muted", className: "fg-muted" })],
          }),
          copyButton(row, segment.index, options),
        ],
      }),
      body,
    ],
  });
}

function assistantBody(row: TranscriptRow, options: TranscriptRenderOptions): UIChild[] {
  const quiet = row.quiet === true;
  return splitMarkdownBlocks(row.content).map((segment, position) =>
    segment.kind === "code"
      ? codeCard(row, segment, options)
      : Markdown({
          source: segment.text,
          label: `${row.heading} content`,
          theme: MARKDOWN_THEME,
          streaming: row.state === "running" && position === 0,
          ...(quiet ? { className: "fg-muted" } : {}),
        }),
  );
}

function transcriptBlock(
  row: TranscriptRow,
  separated: boolean,
  options: TranscriptRenderOptions,
): UIChild {
  if (row.role === "tool") return toolCard(row, separated);
  // Cell layouts ignore padding utilities here; an empty row separates speakers.
  const separator = separated ? [Text({ text: " " })] : [];
  if (row.role === "user") {
    return Stack({
      direction: "column",
      className: "col",
      children: [
        ...separator,
        Card({
          elevation: "none",
          radius: "md",
          className: cx(...CARD_CLASS, "bg-raised"),
          label: `${row.heading} message`,
          children: [
            RichText({
              label: `${row.heading} heading`,
              selectable: false,
              spans: [{ text: row.heading, strong: true, tone: "muted" }],
            }),
            RichText({
              label: `${row.heading} message text`,
              columns: Math.max(8, options.columns - CARD_INSET),
              gap: 0,
              // One paragraph per line keeps blank lines and indentation; each wraps at the card.
              blocks: row.content.split("\n").map((line) => ({
                kind: "paragraph" as const,
                spans: [{ text: line.length === 0 ? " " : line }],
              })),
            }),
          ],
        }),
      ],
    });
  }
  const tone = row.quiet === true ? "muted" : row.state === "done" ? "accent" : "muted";
  const state = STATE_TEXT[row.state];
  const running = row.state === "running";
  return Stack({
    direction: "column",
    className: "col",
    children: [
      ...separator,
      RichText({
        label: `${row.heading} heading`,
        selectable: false,
        spans: [
          { text: `◆ ${row.heading}`, strong: true, tone },
          ...(state.length === 0 || running
            ? []
            : [{ text: ` · ${state}`, tone: "muted" as const }]),
        ],
      }),
      ...assistantBody(row, options),
      ...(running
        ? [
            Text({
              text: `${spinnerGlyph()} ${row.content.length === 0 ? "thinking…" : "writing…"}`,
              className: "fg-accent",
              label: "turn running",
            }),
          ]
        : []),
    ],
  });
}

/** Terminal rows `text` takes when each line wraps at `width`. */
function wrappedRows(text: string, width: number): number {
  return text
    .split("\n")
    .reduce((total, line) => total + Math.max(1, Math.ceil(line.length / Math.max(1, width))), 0);
}

/** Rows a row occupies once drawn at `columns`; the reader fills its window with these. */
export function rowHeight(row: TranscriptRow, columns: number): number {
  const separator = 1;
  if (row.role === "tool") return separator + 3 + (toolDetail(row) === undefined ? 0 : 1);
  if (row.role === "user") return separator + 3 + wrappedRows(row.content, columns - CARD_INSET);
  const body = splitMarkdownBlocks(row.content).reduce(
    (total, segment) =>
      total +
      (segment.kind === "code"
        ? 2 + wrappedRows(segment.code, columns - CARD_INSET)
        : wrappedRows(segment.text, columns)),
    0,
  );
  return separator + 1 + Math.max(1, body) + (row.state === "running" ? 1 : 0);
}
