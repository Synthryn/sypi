export const TRANSCRIPT_WINDOW_SIZE = 160;
export const TRANSCRIPT_RETAINED_ENTRY_LIMIT = TRANSCRIPT_WINDOW_SIZE * 2;

export function transcriptWindowBounds(total, requestedStart, windowSize = TRANSCRIPT_WINDOW_SIZE) {
  const length = Math.max(0, total);
  const size = Math.max(1, windowSize);
  const start = Math.min(
    Number.isInteger(requestedStart) ? Math.max(0, requestedStart) : 0,
    Math.max(0, length - 1),
  );
  return { start, end: Math.min(length, start + size) };
}

export function transcriptLayoutSignature(
  window,
  total,
  entryWindowStart,
  entryWindowTotal,
  detached,
) {
  return `${window.start}:${window.end}:${total}:${entryWindowStart}:${entryWindowTotal}:${detached?.start ?? -1}:${detached?.entries.length ?? 0}`;
}

export function boundEntryWindow(
  entries,
  start,
  total,
  limit = TRANSCRIPT_RETAINED_ENTRY_LIMIT,
  focus = "start",
) {
  if (entries.length <= limit) return { entries, start, total, latest: undefined };
  if (focus === "latest") {
    return {
      entries: entries.slice(-limit),
      start: start + entries.length - limit,
      total,
      latest: undefined,
    };
  }
  const latestSize = Math.min(TRANSCRIPT_WINDOW_SIZE, entries.length);
  return {
    entries: entries.slice(0, limit),
    start,
    total,
    latest: {
      entries: entries.slice(-latestSize),
      start: start + entries.length - latestSize,
      total,
    },
  };
}
