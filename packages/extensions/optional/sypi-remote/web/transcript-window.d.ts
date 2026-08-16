export interface TranscriptWindow {
  readonly start: number;
  readonly end: number;
}

export interface DetachedTranscriptWindow<TEntry> {
  readonly entries: TEntry[];
  readonly start: number;
  readonly total: number;
}

export interface BoundedEntryWindow<TEntry> {
  readonly entries: TEntry[];
  readonly start: number;
  readonly total: number;
  readonly latest: DetachedTranscriptWindow<TEntry> | undefined;
}

export const TRANSCRIPT_WINDOW_SIZE: 160;
export const TRANSCRIPT_RETAINED_ENTRY_LIMIT: 320;
export function transcriptWindowBounds(
  total: number,
  requestedStart: number,
  windowSize?: number,
): TranscriptWindow;
export function transcriptLayoutSignature(
  window: TranscriptWindow,
  total: number,
  entryWindowStart: number,
  entryWindowTotal: number,
  detached?: DetachedTranscriptWindow<unknown>,
): string;
export function boundEntryWindow<TEntry>(
  entries: TEntry[],
  start: number,
  total: number,
  limit?: number,
  focus?: "start" | "latest",
): BoundedEntryWindow<TEntry>;
