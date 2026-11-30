import { DONE_MS, focusEnd } from "./focus.ts";
import type { SegmentRender } from "./segments.ts";

/** The wall clock; follows the host's minute tick, so it stays current on an idle screen. */
export const clockSegment: SegmentRender = ({ config }) => {
  const at = new Date();
  const text = at.toLocaleTimeString("en-US", {
    hour: config.statusline.clock24h ? "2-digit" : "numeric",
    minute: "2-digit",
    hour12: !config.statusline.clock24h,
    hourCycle: config.statusline.clock24h ? "h23" : "h12",
  });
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
