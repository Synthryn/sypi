import { useUiMode } from "../slots/slot.tsx";
import { useEnvironment } from "../theme/context.tsx";
import type { SypiConfig } from "../config/schema.ts";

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
 * (full width, left-anchored, your messages on the left); Full and Zen keep the centred column.
 */
export function transcriptLayout(
  cli: boolean,
  transcript: SypiConfig["transcript"],
  userAlign: "auto" | "right" | "left",
): TranscriptLayout {
  return {
    userAlign: userAlign === "auto" ? (cli ? "left" : "right") : userAlign,
    bubbleWidth:
      transcript.bubbleWidth === "auto" ? (cli ? "full" : "4/5") : transcript.bubbleWidth,
    gutter: number(transcript.gutter, cli ? 0 : 2),
    columnWidth: number(transcript.columnWidth, cli ? 400 : 100),
  };
}

export function useTranscriptLayout(): TranscriptLayout {
  const { config } = useEnvironment();
  return transcriptLayout(useUiMode() === "minimal", config.transcript, config.chat.userAlign);
}

/** Zen's text edge sits two cells inside the gutter (its bubbles reach back to the gutter). */
export const ZEN_GUTTER_CLASS = [
  "pl-col-2 pr-0",
  "ml-col-1 pl-col-2 pr-col-1",
  "ml-col-2 pl-col-2 pr-col-2",
  "ml-col-3 pl-col-2 pr-col-3",
] as const;
