import { useUiMode } from "../slots/slot.tsx";
import { useEnvironment } from "../theme/context.tsx";
import { useMetrics } from "./metrics.ts";
import type { SypiConfig } from "../config/schema.ts";

/** Zen has no sidebars, so its centred column takes their width (cells). */
const ZEN_COLUMN_WIDTH = 140;

type Bubble = "1/2" | "2/3" | "3/4" | "4/5" | "full";

export interface TranscriptLayout {
  readonly userAlign: "right" | "left";
  readonly bubbleWidth: Bubble;
  readonly gutter: number;
  readonly columnWidth: number;
}

const number = (value: string, auto: number): number => {
  const n = Number(value);
  return value === "auto" || !Number.isFinite(n) ? auto : n;
};

/**
 * The transcript's `auto` layout settings resolved for one interface: Minimal is the plain CLI look
 * (full width, left-anchored, your messages on the left); Full keeps the centred column and Zen widens it.
 */
function transcriptLayout(
  cli: boolean,
  zen: boolean,
  transcript: SypiConfig["transcript"],
  userAlign: "auto" | "right" | "left",
  page: number,
): TranscriptLayout {
  return {
    userAlign: userAlign === "auto" ? (cli ? "left" : "right") : userAlign,
    bubbleWidth:
      transcript.bubbleWidth === "auto" ? (cli ? "full" : "4/5") : transcript.bubbleWidth,
    gutter: number(transcript.gutter, cli ? 0 : page),
    columnWidth: number(transcript.columnWidth, cli ? 400 : zen ? ZEN_COLUMN_WIDTH : 100),
  };
}

/**
 * The left edge of whatever holds messages: a bar that shows a focused feed, in the first column of
 * the side margin. Messages leave that column out of their own margin, so every holder needs it.
 */
export function useFeedEdge(): string {
  return useTranscriptLayout().gutter === 0
    ? "border-l-0"
    : "border-l-2 border-transparent data-[focus-visible]:border-ring";
}

export function useTranscriptLayout(): TranscriptLayout {
  const { config } = useEnvironment();
  // The margin follows the page padding, so replies share the composer's left edge at every width.
  const { page } = useMetrics();
  return transcriptLayout(
    useUiMode() === "minimal",
    config.ui.mode === "zen",
    config.transcript,
    config.chat.userAlign,
    page,
  );
}
