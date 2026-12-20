import { useUiMode } from "../slots/slot.tsx";
import { useEnvironment } from "../theme/context.tsx";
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
export function transcriptLayout(
  cli: boolean,
  zen: boolean,
  transcript: SypiConfig["transcript"],
  userAlign: "auto" | "right" | "left",
): TranscriptLayout {
  return {
    userAlign: userAlign === "auto" ? (cli ? "left" : "right") : userAlign,
    bubbleWidth:
      transcript.bubbleWidth === "auto" ? (cli ? "full" : "4/5") : transcript.bubbleWidth,
    gutter: number(transcript.gutter, cli ? 0 : 2),
    columnWidth: number(transcript.columnWidth, cli ? 400 : zen ? ZEN_COLUMN_WIDTH : 100),
  };
}

export function useTranscriptLayout(): TranscriptLayout {
  const { config } = useEnvironment();
  return transcriptLayout(
    useUiMode() === "minimal",
    config.ui.mode === "zen",
    config.transcript,
    config.chat.userAlign,
  );
}
