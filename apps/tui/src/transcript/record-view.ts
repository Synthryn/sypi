import {
  Button,
  Card,
  CodeBlock,
  cx,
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
import { diffCardModel, type DiffCardRow } from "./diff-card.ts";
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
  /** `full` draws cards and labels; `minimal` draws bare lines (`>`, `✓`, `±`). Default `full`. */
  readonly look?: TranscriptLook;
}

export type TranscriptLook = "full" | "minimal";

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
function cardAction(text: string, look: TranscriptLook = "full") {
  return {
    ...ONE_ROW_BUTTON,
    ...(look === "minimal" ? { className: "border-0 rounded-none fg-muted" } : {}),
    style: {
      layout: {
        ...ONE_ROW_BUTTON.style.layout,
        width: {
          kind: "cells" as const,
          value: Array.from(text).length + (look === "minimal" ? 0 : 2),
        },
      },
    },
    children: text,
  };
}

const CARD_CLASS = ["col", "gap-0", "px-1", "py-0", "border-border"] as const;
/** Horizontal padding of a fenced code block. */
const BLOCK_INSET = 2;
/** The `> ` marker column of a Minimal user message. */
const MARKER_INSET = 2;
/** A Full user card: two border cells and one padding cell each side. */
const USER_CARD_INSET = 4;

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
        : transcriptBlock(
            row,
            context.index > 0 && !joinsToolRun(rows[context.index - 1], row, options),
            options,
          );
    },
  };
}

/** Minimal lists consecutive tools as one run without blank rows between them. */
function joinsToolRun(
  previous: TranscriptRow | undefined,
  row: TranscriptRow,
  options: TranscriptRenderOptions,
): boolean {
  return options.look === "minimal" && previous?.role === "tool" && row.role === "tool";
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

interface ToolSpan {
  readonly text: string;
  readonly strong?: boolean;
  readonly tone?: "success" | "danger" | "muted";
}

/** The detail of a tool row: the file change as path and counts, or an unusual outcome line. */
function toolDetail(row: TranscriptRow): readonly ToolSpan[] | undefined {
  if (row.content.length === 0) return undefined;
  const change = FILE_CHANGE.exec(row.content);
  if (change)
    return [
      { text: change[1] ?? "", strong: true },
      { text: "  " },
      { text: `+${change[2]}`, tone: "success", strong: true },
      { text: " " },
      { text: `−${change[3]}`, tone: "danger", strong: true },
      { text: " · collapsed diff", tone: "muted" },
    ];
  const outcome = TOOL_OUTCOME.exec(row.content);
  // The outcome is already the row's state; only unusual detail adds text of its own.
  if (outcome && ["completed", "cancelled", "failed", "outcome unknown"].includes(outcome[1] ?? ""))
    return undefined;
  return [{ text: row.content, tone: "muted" }];
}

/** The one status line of a tool: icon, name, state and detail, then the details control. */
function toolLine(row: TranscriptRow, look: TranscriptLook): UIChild {
  const detail = toolDetail(row);
  const expand = row.expand;
  return Stack({
    direction: "row",
    gap: 1,
    className: "row items-center w-full",
    children: [
      Stack({
        direction: "row",
        gap: 1,
        className: "row items-center grow overflow-clip",
        children: [
          stateIcon(row.state),
          RichText({
            label: `${row.heading} status`,
            selectable: false,
            spans: [
              { text: row.heading, strong: look === "full" },
              ...(row.state === "done"
                ? []
                : [
                    {
                      text: ` · ${STATE_TEXT[row.state]}`,
                      tone: STATE_TONE[row.state],
                    },
                  ]),
              ...(detail ? [{ text: "  " }, ...detail] : []),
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
              ...cardAction("›", look),
            }),
          ]
        : []),
    ],
  });
}

/** Full: one bordered summary row. Minimal: a bare `✓ Read  path` line. */
function toolCard(row: TranscriptRow, separated: boolean, look: TranscriptLook): UIChild {
  return Stack({
    direction: "column",
    className: "col",
    children: [
      ...(separated ? [Text({ text: " " })] : []),
      look === "minimal"
        ? toolLine(row, look)
        : Card({
            elevation: "none",
            radius: "md",
            className: cx(...CARD_CLASS, "bg-surface"),
            label: `${row.heading} tool`,
            children: [toolLine(row, look)],
          }),
    ],
  });
}

const MARKDOWN_THEME = {
  heading: "fg-focus bold",
  link: "fg-accent",
  inlineCode: "fg-accent bg-raised",
  listBullet: "fg-accent",
  quote: "fg-muted italic",
  quoteBorder: "fg-accent",
  hr: "fg-muted",
} as const;

function copyButton(row: TranscriptRow, index: number, options: TranscriptRenderOptions): UIChild {
  const look = options.look ?? "full";
  return Button({
    label: `Copy block ${index + 1} of ${row.heading}`,
    commandId: options.copyCommandId(row.id, index),
    variant: "ghost",
    disabled: !options.copyEnabled,
    ...cardAction("Copy", look),
  });
}

const DIFF_TINT = {
  added: "bg-diff-add-bg",
  removed: "bg-diff-del-bg",
} as const;
const DIFF_MARKER = {
  added: "+",
  removed: "−",
  context: " ",
  hunk: " ",
} as const;
const DIFF_MARKER_CLASS = {
  added: "fg-success bold",
  removed: "fg-danger bold",
} as const;

/** One physical diff row: gutter, marker and text; Full tints the whole row, Minimal only colors the marker. */
function diffRowView(row: DiffCardRow, gutter: number, look: TranscriptLook): UIChild {
  const changed = row.kind === "added" || row.kind === "removed";
  const number = row.number === undefined ? "" : String(row.number);
  return Stack({
    direction: "row",
    className: cx("row", "w-full", look === "full" && changed && DIFF_TINT[row.kind]),
    children: [
      ...(gutter > 0
        ? [
            Text({
              text: ` ${number.padStart(gutter)} `,
              className: "fg-muted",
              selectable: false,
            }),
          ]
        : []),
      Text({
        text: `${row.number === undefined ? " " : DIFF_MARKER[row.kind]}${look === "full" ? " " : "  "}`,
        ...(changed ? { className: DIFF_MARKER_CLASS[row.kind] } : {}),
        selectable: false,
      }),
      Text({
        text: row.text === "" ? " " : row.text,
        ...(row.kind === "hunk" ? { className: "fg-muted" } : {}),
      }),
    ],
  });
}

/** A patch block: Full is a card (file header with counts, line numbers, tinted rows); Minimal is `±` lines under the file name. */
function diffCard(
  row: TranscriptRow,
  segment: Extract<MarkdownSegment, { kind: "code" }>,
  options: TranscriptRenderOptions,
  look: TranscriptLook,
): UIChild {
  const full = look === "full";
  const model = diffCardModel(segment.code, full ? options.columns : options.columns - 1, full);
  const header = RichText({
    label: "diff file",
    selectable: false,
    spans: full
      ? [
          { text: model.file, strong: true },
          { text: "  " },
          { text: `+${model.added}`, tone: "success", strong: true },
          { text: " " },
          { text: `−${model.removed}`, tone: "danger", strong: true },
        ]
      : [{ text: model.file }],
  });
  return Stack({
    direction: "column",
    className: cx("col", "w-full", full && "bg-code"),
    label: "diff code",
    children: [
      Stack({
        direction: "row",
        gap: 1,
        className: cx("row", "items-center", "w-full", full && "bg-raised px-1"),
        children: [
          Stack({
            direction: "row",
            className: "row grow overflow-clip",
            children: [header],
          }),
          copyButton(row, segment.index, options),
        ],
      }),
      ...model.rows.map((diffRow) => diffRowView(diffRow, model.gutter, look)),
      ...(model.hidden > 0
        ? [
            Text({
              text: `… ${model.hidden} more lines`,
              className: "fg-muted px-1",
            }),
          ]
        : []),
    ],
  });
}

/** A fenced block: language label and copy control over the highlighted body. */
function codeCard(
  row: TranscriptRow,
  segment: Extract<MarkdownSegment, { kind: "code" }>,
  options: TranscriptRenderOptions,
): UIChild {
  const look = options.look ?? "full";
  if (isUnifiedPatch(segment.language, segment.code)) return diffCard(row, segment, options, look);
  const language = segment.language.length === 0 ? "text" : segment.language;
  // Code blocks differ in height, and every distinct rounded box is its own graphics image; a
  // square color block keeps the frame inside the terminal's image budget.
  return Stack({
    direction: "column",
    className: cx("col", "px-1", look === "full" && "bg-code"),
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
      CodeBlock({
        code: segment.code,
        ...(segment.language.length === 0 ? {} : { language: segment.language }),
        columns: Math.max(8, options.columns - BLOCK_INSET),
        wrap: true,
        label: `${language} block`,
        copyCommandId: options.copyCommandId(row.id, segment.index),
      }),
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

/** A role chip: the speaker on a filled tag, one cell of side padding inside the fill. */
function roleChip(row: TranscriptRow, className: string, extra: readonly string[] = []): UIChild {
  return Stack({
    direction: "row",
    gap: 0,
    className: "row items-center",
    label: `${row.heading} heading`,
    children: [
      Text({
        text: ` ${row.heading.toUpperCase()} `,
        className: `${className} bold`,
        selectable: false,
      }),
      ...extra.map((text) =>
        Text({ text: ` · ${text}`, className: "fg-muted", selectable: false }),
      ),
    ],
  });
}

/** The user's words: Full is a card under a `YOU` chip; Minimal a cyan `>` with a hanging indent. */
function userBlock(
  row: TranscriptRow,
  separator: UIChild[],
  options: TranscriptRenderOptions,
  look: TranscriptLook,
): UIChild {
  const lines = row.content.split("\n");
  const message = RichText({
    label: `${row.heading} message text`,
    columns: Math.max(8, options.columns - (look === "full" ? USER_CARD_INSET : MARKER_INSET)),
    gap: 0,
    // One paragraph per line keeps blank lines and indentation; each wraps at the column.
    blocks: lines.map((line, index) => ({
      kind: "paragraph" as const,
      spans: [
        {
          text: line.length === 0 ? " " : line,
          strong: look === "minimal" && index === 0 && lines.length > 1,
        },
      ],
    })),
  });
  return Stack({
    direction: "column",
    className: "col",
    children: [
      ...separator,
      ...(look === "full"
        ? [
            Card({
              elevation: "none",
              radius: "md",
              className: cx(...CARD_CLASS, "bg-surface"),
              label: `${row.heading} message`,
              children: [roleChip(row, "bg-role-user fg-canvas"), message],
            }),
          ]
        : [
            Stack({
              direction: "row",
              gap: 1,
              className: "row",
              label: `${row.heading} message`,
              children: [
                Text({
                  text: ">",
                  className: "fg-role-user bold",
                  label: `${row.heading} marker`,
                  selectable: false,
                }),
                message,
              ],
            }),
          ]),
    ],
  });
}

function transcriptBlock(
  row: TranscriptRow,
  separated: boolean,
  options: TranscriptRenderOptions,
): UIChild {
  const look = options.look ?? "full";
  if (row.role === "tool") return toolCard(row, separated, look);
  // Cell layouts ignore padding utilities here; an empty row separates speakers.
  const separator = separated ? [Text({ text: " " })] : [];
  if (row.role === "user") return userBlock(row, separator, options, look);
  const state = STATE_TEXT[row.state];
  const running = row.state === "running";
  const stateText = state.length === 0 || running ? [] : [state];
  return Stack({
    direction: "column",
    className: "col",
    children: [
      ...separator,
      ...(look === "full"
        ? [
            roleChip(
              row,
              row.state === "failed"
                ? "bg-role-error fg-canvas"
                : row.quiet === true || !(row.state === "done" || running)
                  ? "bg-raised fg-muted"
                  : "bg-role-assistant fg-canvas",
              stateText,
            ),
          ]
        : []),
      ...assistantBody(row, options),
      ...(look === "minimal"
        ? stateText.map((text) => Text({ text: `· ${text}`, className: "fg-muted" }))
        : []),
      ...(running
        ? [
            Text({
              text: `${spinnerGlyph()} ${row.content.length === 0 ? "thinking…" : "writing…"}`,
              className: look === "full" ? "fg-accent" : "fg-role-user",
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
export function rowHeight(
  row: TranscriptRow,
  columns: number,
  look: TranscriptLook = "full",
): number {
  const full = look === "full";
  const separator = 1;
  if (row.role === "tool") return separator + (full ? 3 : 1);
  if (row.role === "user")
    return (
      separator +
      (full ? 3 : 0) +
      wrappedRows(row.content, columns - (full ? USER_CARD_INSET : MARKER_INSET))
    );
  const body = splitMarkdownBlocks(row.content).reduce((total, segment) => {
    if (segment.kind !== "code") return total + wrappedRows(segment.text, columns);
    if (isUnifiedPatch(segment.language, segment.code)) {
      const model = diffCardModel(segment.code, full ? columns : columns - 1, full);
      return total + 1 + model.rows.length + (model.hidden > 0 ? 1 : 0);
    }
    return total + 2 + wrappedRows(segment.code, columns - BLOCK_INSET);
  }, 0);
  const stateLine = !full && STATE_TEXT[row.state] !== "" && row.state !== "running" ? 1 : 0;
  return (
    separator + (full ? 1 : 0) + Math.max(1, body) + stateLine + (row.state === "running" ? 1 : 0)
  );
}
