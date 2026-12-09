import type { RequestTiming } from "./reported.ts";

/**
 * Times one provider call from the progress callback the dialect already drives: the first text it
 * reports is the first token. `onProgress` forwards to the caller's own callback.
 */
export function timeRequest(onProgress?: (text: string) => void): {
  readonly onProgress: (text: string) => void;
  timing(): RequestTiming;
} {
  const startedAtMs = Date.now();
  let firstTokenAtMs: number | undefined;
  return {
    onProgress(text) {
      if (firstTokenAtMs === undefined && text.length > 0) firstTokenAtMs = Date.now();
      onProgress?.(text);
    },
    timing: () => ({ startedAtMs, ...(firstTokenAtMs === undefined ? {} : { firstTokenAtMs }) }),
  };
}
