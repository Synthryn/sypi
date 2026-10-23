import type { TranscriptEntry } from "sytui/ui";
import type { RuntimeClientSnapshot, RuntimeTranscriptEntry } from "../shell/shell.tsx";

/** Status appears once as the row label, never inside the body text. */
function transcriptRow(entry: RuntimeTranscriptEntry): TranscriptEntry {
  if (entry.kind === "user")
    return { id: entry.id, content: entry.content, kind: "plain", label: "You", role: "user" };
  const outcomeUnknown =
    entry.status === "unknown" ||
    entry.title === "outcome unknown" ||
    entry.title === "interrupted work";
  const state =
    entry.status === "running"
      ? " · running"
      : entry.status === "cancelled"
        ? " · stopped"
        : entry.status === "failed" || entry.status === "unknown"
          ? outcomeUnknown
            ? " · outcome unknown"
            : " · failed"
          : "";
  return {
    id: entry.id,
    content: entry.error === undefined ? entry.content : `${entry.content}\n${entry.error}`,
    kind: entry.kind === "tool" ? "plain" : "markdown",
    label: `${entry.kind === "tool" ? (entry.title ?? "Tool") : "Assistant"}${state}`,
    role: entry.kind === "assistant" ? "assistant" : entry.kind === "tool" ? "tool" : "system",
  };
}

/** Navigation only projects captured entries; it never requests or replays history. */
export function createTranscriptState(initial: RuntimeClientSnapshot, invalidate: () => void) {
  let snapshot = initial;
  let openOriginal: ((entry: RuntimeTranscriptEntry) => void) | undefined;
  let generation = 0;
  let following = true;
  let anchor: string | undefined;
  let lastOffset = 0;
  let anchorMissing = false;
  let windowSize = 1;
  function start(): number {
    const maximum = Math.max(0, snapshot.transcript.length - windowSize);
    if (following) return maximum;
    const index = snapshot.transcript.findIndex((entry) => entry.id === anchor);
    return Math.min(maximum, Math.max(0, index < 0 ? lastOffset : index));
  }
  return {
    setOriginalOpener(this: void, opener: (entry: RuntimeTranscriptEntry) => void) {
      openOriginal = opener;
    },
    read(columns: number, rows: number) {
      const compact = columns < 40 || rows < 12;
      windowSize = compact ? 1 : Math.max(1, Math.min(3, Math.floor((rows - 3) / 4)));
      const offset = start();
      const total = snapshot.transcript.length;
      const last = Math.min(total, offset + windowSize);
      return {
        generation,
        offset,
        total,
        last,
        following,
        windowSize,
        entries: snapshot.transcript.slice(offset, offset + windowSize).map(transcriptRow),
        results: snapshot.transcript
          .slice(offset, offset + windowSize)
          .filter((entry) => entry.original),
        message: anchorMissing
          ? total === 0
            ? "Reading entry unavailable; no captured entries"
            : "Reading entry unavailable; nearest captured entry"
          : total === 0
            ? "No captured entries"
            : `${following ? "Live" : "Reading"} ${offset + 1}–${last}/${total}${!following && last < total ? " · newer captured entries" : ""}`,
      };
    },
    get actions() {
      const capturedGeneration = generation;
      function move(delta: number): void {
        if (capturedGeneration !== generation || snapshot.transcript.length === 0) return;
        lastOffset = Math.min(
          Math.max(0, snapshot.transcript.length - windowSize),
          Math.max(0, start() + delta),
        );
        anchor = snapshot.transcript[lastOffset]?.id;
        following = false;
        anchorMissing = false;
        invalidate();
      }
      return {
        ...Object.fromEntries(
          snapshot.transcript
            .filter((entry) => entry.original)
            .map((entry) => [
              `transcript.result.${generation}.${entry.id}`,
              () => {
                if (
                  capturedGeneration === generation &&
                  snapshot.connection === "connected" &&
                  snapshot.transcript.includes(entry)
                )
                  openOriginal?.(entry);
              },
            ]),
        ),
        [`transcript.earlier.${generation}`]: () => move(-1),
        [`transcript.later.${generation}`]: () => move(1),
        [`transcript.live.${generation}`]: () => {
          if (capturedGeneration !== generation) return;
          following = true;
          anchor = undefined;
          anchorMissing = false;
          invalidate();
        },
      };
    },
    revealCapturedEntry(this: void, entry: RuntimeClientSnapshot["transcript"][number]): boolean {
      if (snapshot.connection !== "connected") return false;
      const index = snapshot.transcript.indexOf(entry);
      if (index < 0) return false;
      anchor = entry.id;
      lastOffset = index;
      following = false;
      anchorMissing = false;
      invalidate();
      return true;
    },
    updateSnapshot(this: void, next: RuntimeClientSnapshot): void {
      const sameScope =
        snapshot.profile.id === next.profile.id &&
        snapshot.projection.identity.runtimeId === next.projection.identity.runtimeId &&
        snapshot.projection.identity.historyId === next.projection.identity.historyId &&
        snapshot.projection.identity.sessionId === next.projection.identity.sessionId;
      if (!sameScope) {
        generation++;
        following = true;
        anchor = undefined;
        anchorMissing = false;
        lastOffset = 0;
      } else {
        if (snapshot.connection !== next.connection) generation++;
        if (!following) {
          lastOffset = start();
          if (!next.transcript.some((entry) => entry.id === anchor)) {
            anchorMissing = true;
            anchor =
              next.transcript[
                Math.min(lastOffset, Math.max(0, next.transcript.length - windowSize))
              ]?.id;
          }
        }
      }
      snapshot = next;
      invalidate();
    },
    dispose(): void {
      generation++;
    },
  };
}
