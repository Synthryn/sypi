import type { RequestTiming } from "./reported.ts";

/**
 * The first text `onProgress` reports is taken as the first token. A reply that is not streamed
 * (`streams` false) delivers its whole text at the end, so it has no first token to time.
 */
export function timeRequest(
  onProgress?: (text: string) => void,
  streams = true,
): {
  readonly onProgress: (text: string) => void;
  timing(): RequestTiming;
} {
  const startedAtMs = Date.now();
  let firstTokenAtMs: number | undefined;
  return {
    onProgress(text) {
      if (streams && firstTokenAtMs === undefined && text.length > 0) firstTokenAtMs = Date.now();
      onProgress?.(text);
    },
    timing: () => ({ startedAtMs, ...(firstTokenAtMs === undefined ? {} : { firstTokenAtMs }) }),
  };
}
