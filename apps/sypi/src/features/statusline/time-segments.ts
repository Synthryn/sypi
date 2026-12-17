import { clockText } from "../../text/clock.ts";
import { DONE_MS, focusEnd } from "./focus.ts";
import type { SegmentRender } from "./segments.ts";

/** The wall clock; follows the host's minute tick, so it stays current on an idle screen. */
export const clockSegment: SegmentRender = ({ config }) => {
  const text = clockText(Date.now(), config.turns.clock, false, config.statusline.clockSeconds);
  return { text, tone: "neutral", refresh: "minute" };
};

/** The focus timer: minutes left, then `focus done` for ten minutes; nothing with no session. */
export const focusSegment: SegmentRender = () => {
  const end = focusEnd.get();
  const now = Date.now();
  if (end === undefined) return null;
  if (end > now)
    return {
      text: `focus ${Math.ceil((end - now) / 60_000)}m`,
      tone: "info",
      refresh: "minute",
    };
  return now - end < DONE_MS ? { text: "focus done", tone: "success", refresh: "minute" } : null;
};
