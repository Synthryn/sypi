import {
  Markdown,
  RichText,
  Stack,
  Text,
  type TranscriptRecord,
  type TranscriptRecordRenderContext,
} from "sytui/ui";
import type { UIChild } from "@sytui/jsx";

export type TranscriptRowState = "done" | "queued" | "running" | "stopped" | "failed" | "unknown";

/** Presentation facts for one captured row; status stays in the heading, never in the body. */
export interface TranscriptRow {
  readonly id: string;
  readonly role: "user" | "assistant" | "tool";
  readonly heading: string;
  readonly state: TranscriptRowState;
  readonly content: string;
}

const STATE_TEXT: Readonly<Record<TranscriptRowState, string>> = {
  done: "",
  queued: " · queued",
  running: " · running",
  stopped: " · stopped",
  failed: " · failed",
  unknown: " · outcome unknown",
};

const STATE_MARK: Readonly<Record<TranscriptRowState, string>> = {
  done: "✓",
  queued: "·",
  running: "…",
  stopped: "■",
  failed: "✗",
  unknown: "?",
};

const STATE_TONE = {
  done: "success",
  queued: "muted",
  running: "accent",
  stopped: "muted",
  failed: "danger",
  unknown: "muted",
} as const;

/** Records carry identity and body; the renderer recovers the role from the same window. */
export function transcriptRecords(rows: readonly TranscriptRow[]): {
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
        : transcriptBlock(row, context.index > 0);
    },
  };
}

function transcriptBlock(row: TranscriptRow, separated: boolean): UIChild {
  const heading = `${row.heading}${STATE_TEXT[row.state]}`;
  if (row.role === "tool") {
    return Stack({
      direction: "column",
      className: "col bg-raised px-1",
      children: [
        RichText({
          label: `${row.heading} tool`,
          selectable: false,
          spans: [
            { text: `${STATE_MARK[row.state]} `, tone: STATE_TONE[row.state], strong: true },
            { text: heading, strong: true },
          ],
        }),
        ...(row.content.length === 0 ? [] : [Text({ text: row.content, tone: "muted" })]),
      ],
    });
  }
  const headingRow = RichText({
    label: `${row.heading} heading`,
    selectable: false,
    spans: [
      {
        text: heading,
        strong: true,
        tone:
          row.role === "user" ? "muted" : row.state === "done" ? "accent" : STATE_TONE[row.state],
      },
    ],
  });
  // Cell layouts ignore padding utilities here; an empty row separates speakers.
  const separator = separated ? [Text({ text: " " })] : [];
  if (row.role === "user") {
    // The speaker's own message sits in a raised block; replies stay on the canvas. The block is
    // square: a rounded two-row box draws its second row's text twice on the Kitty route.
    return Stack({
      direction: "column",
      className: "col",
      children: [
        ...separator,
        Stack({
          direction: "column",
          className: "col bg-raised px-1",
          children: [headingRow, Text({ text: row.content })],
        }),
      ],
    });
  }
  return Stack({
    direction: "column",
    className: "col",
    children: [
      ...separator,
      headingRow,
      Markdown({ source: row.content, label: `${row.heading} content` }),
    ],
  });
}
