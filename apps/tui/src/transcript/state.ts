import { historyMessageIdentifier } from "../../../../packages/runtime/src/sessions/history-page.ts";
import type { RuntimeClientSnapshot, RuntimeTranscriptEntry } from "../shell/shell.tsx";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createHistoryWindow } from "./history.ts";
import { rowHeight, type TranscriptRow } from "./record-view.ts";
import { codeBlockAt, splitMarkdownBlocks } from "./markdown-blocks.ts";

export type TranscriptHistoryLoader = NonNullable<RemoteProfilePeer["pageSessionHistory"]>;

/** Status appears once in the row heading, never inside the body text. */
function transcriptRow(entry: RuntimeTranscriptEntry, generation: number): TranscriptRow {
  if (entry.kind === "user")
    return { id: entry.id, role: "user", heading: "You", state: "done", content: entry.content };
  const outcomeUnknown =
    entry.status === "unknown" ||
    entry.title === "outcome unknown" ||
    entry.title === "interrupted work";
  return {
    id: entry.id,
    role: entry.kind === "tool" ? "tool" : "assistant",
    heading:
      entry.kind === "tool"
        ? (entry.title ?? "Tool")
        : entry.kind === "reasoning"
          ? "Thinking"
          : entry.kind === "system"
            ? "System"
            : "SyPi",
    state:
      entry.status === "running"
        ? "running"
        : entry.status === "queued"
          ? "queued"
          : entry.status === "cancelled"
            ? "stopped"
            : entry.status === "failed" || entry.status === "unknown"
              ? outcomeUnknown
                ? "unknown"
                : "failed"
              : "done",
    content: entry.error === undefined ? entry.content : `${entry.content}\n${entry.error}`,
    ...(entry.kind === "reasoning" || entry.kind === "system" ? { quiet: true } : {}),
    ...(entry.original
      ? {
          expand: {
            label: `Expand result ${entry.title ?? entry.id}`,
            commandId: `transcript.result.${generation}.${entry.id}`,
          },
        }
      : {}),
  };
}

/** Earlier/Later/Live/Older controls and the position message. */
const TRANSCRIPT_CONTROL_ROWS = 3;
/** Upper bound on materialized entries, independent of terminal height. */
const MAX_TRANSCRIPT_WINDOW = 48;

/** Rows the reader reserves for one entry at the given width. */
function entryRows(entry: RuntimeTranscriptEntry, width: number): number {
  return rowHeight(transcriptRow(entry, 0), width);
}

export function transcriptCopyCommandId(generation: number, rowId: string, index: number): string {
  return `transcript.copy.${generation}.${rowId}.${index}`;
}

/** Copies fenced-block text to the clipboard and reports how the write went. */
export type TranscriptCopy = (text: string) => Promise<string>;

/** Saved history is inert text; only the runtime reads retained evidence. */
export function createTranscriptState(initial: RuntimeClientSnapshot, invalidate: () => void) {
  let snapshot = initial;
  let entries = initial.transcript;
  let history = createHistoryWindow();
  let loadHistory: TranscriptHistoryLoader | undefined;
  let pending = false;
  let disposed = false;
  let historyRequest = 0;
  let historyMessage = "";
  function materialize(): void {
    const retained = history.read();
    const live = retained.includesTail ? snapshot.transcript : [];
    const liveIds = new Set(live.map((entry) => entry.id));
    entries = [
      ...retained.entries
        .filter((entry) => !liveIds.has(entry.id))
        .map((entry) => ({
          id: entry.id,
          kind: entry.kind,
          status: "completed" as const,
          content: entry.content,
        })),
      ...live,
    ];
  }
  let openOriginal: ((entry: RuntimeTranscriptEntry) => void) | undefined;
  let copy: TranscriptCopy | undefined;
  let copyNote = "";
  let copyRequest = 0;
  let generation = 0;
  let following = true;
  let anchor: string | undefined;
  let lastOffset = 0;
  let anchorMissing = false;
  let windowSize = 1;
  /** Fill the reader with whole entries: from the tail when live, from the anchor when reading. */
  function fittingWindow(columns: number, rows: number): number {
    const budget = rows - TRANSCRIPT_CONTROL_ROWS;
    const width = Math.max(1, columns - 2);
    const from = following ? entries.length - 1 : start();
    let used = 0;
    let count = 0;
    for (
      let index = from;
      index >= 0 && index < entries.length && count < MAX_TRANSCRIPT_WINDOW;
      index += following ? -1 : 1
    ) {
      const entry = entries[index];
      if (entry === undefined) break;
      used += entryRows(entry, width);
      if (count > 0 && used > budget) break;
      count += 1;
    }
    return Math.max(1, count);
  }
  async function copyBlock(
    capturedGeneration: number,
    entry: RuntimeTranscriptEntry,
    index: number,
  ): Promise<void> {
    const code = codeBlockAt(entry.content, index);
    if (capturedGeneration !== generation || copy === undefined || code === undefined) return;
    const request = ++copyRequest;
    let note: string;
    try {
      note = await copy(code);
    } catch {
      note = "Clipboard unavailable; nothing copied.";
    }
    if (disposed || request !== copyRequest) return;
    copyNote = note;
    invalidate();
  }
  function start(): number {
    const maximum = Math.max(0, entries.length - windowSize);
    if (following) return maximum;
    const index = entries.findIndex((entry) => entry.id === anchor);
    return Math.max(0, index < 0 ? lastOffset : index);
  }
  async function requestHistory(direction: "older" | "newer"): Promise<void> {
    if (disposed || pending || snapshot.connection !== "connected") return;
    const request = history.request(direction);
    if (!request) {
      historyMessage =
        direction === "older"
          ? "Beginning of saved history"
          : "Newer history unavailable · use Live";
      invalidate();
      return;
    }
    if (!loadHistory) {
      historyMessage = "Older history unavailable";
      invalidate();
      return;
    }
    const captured = generation;
    const ticket = ++historyRequest;
    const identity = snapshot.projection.identity;
    const profileId = snapshot.profile.id;
    if (following) {
      anchor = entries[start()]?.id;
      following = false;
    }
    pending = true;
    historyMessage = "Loading older history…";
    invalidate();
    try {
      const beforeMessageId =
        request.cursor === undefined
          ? snapshot.transcript.find(
              (entry) => entry.canonicalMessage === true && historyMessageIdentifier(entry.id),
            )?.id
          : undefined;
      const page = await loadHistory(identity, profileId, request.cursor, 8, beforeMessageId);
      if (disposed || captured !== generation || ticket !== historyRequest) return;
      if (
        page.profileId !== profileId ||
        page.identity.runtimeId !== identity.runtimeId ||
        page.identity.historyId !== identity.historyId ||
        page.identity.sessionId !== identity.sessionId
      )
        throw new Error("history owner changed");
      history.accept(request.index, page);
      materialize();
      if (!entries.some((entry) => entry.id === anchor)) {
        anchor = entries[direction === "older" ? entries.length - windowSize : 0]?.id;
        anchorMissing = true;
      }
      historyMessage =
        page.nextCursor === null ? "Beginning of saved history" : "Saved history · generic text";
    } catch {
      if (!disposed && captured === generation && ticket === historyRequest)
        historyMessage = "Older history unavailable";
    } finally {
      if (!disposed && captured === generation && ticket === historyRequest) {
        pending = false;
        invalidate();
      }
    }
  }
  return {
    setHistoryLoader(this: void, loader: TranscriptHistoryLoader) {
      loadHistory = loader;
    },
    setOriginalOpener(this: void, opener: (entry: RuntimeTranscriptEntry) => void) {
      openOriginal = opener;
    },
    setCopy(this: void, next: TranscriptCopy): void {
      copy = next;
      invalidate();
    },
    read(columns: number, rows: number) {
      const compact = columns < 40 || rows < 12;
      windowSize = compact ? 1 : fittingWindow(columns, rows);
      const offset = start();
      const total = entries.length;
      const last = Math.min(total, offset + windowSize);
      return {
        generation,
        offset,
        total,
        last,
        following,
        windowSize,
        canLoadOlder: !pending && snapshot.connection === "connected",
        hasNewerHistory: !history.read().includesTail,
        entries: entries
          .slice(offset, offset + windowSize)
          .map((entry) => transcriptRow(entry, generation)),
        copyEnabled: copy !== undefined,
        message:
          (anchorMissing
            ? total === 0
              ? "Reading entry unavailable; no captured entries"
              : "Reading entry unavailable; nearest captured entry"
            : total === 0
              ? "No captured entries"
              : `${following ? "Live" : "Reading"} ${offset + 1}–${last}/${total}${!following && last < total ? " · newer captured entries" : ""}`) +
          (historyMessage ? ` · ${historyMessage}` : "") +
          (copyNote ? ` · ${copyNote}` : ""),
      };
    },
    get actions() {
      const capturedGeneration = generation;
      function move(delta: number): void {
        if (capturedGeneration !== generation) return;
        if (delta < 0 && start() === 0) {
          void requestHistory("older");
          return;
        }
        if (delta > 0 && start() + windowSize >= entries.length && !history.read().includesTail) {
          void requestHistory("newer");
          return;
        }
        if (entries.length === 0) return;
        lastOffset = Math.min(Math.max(0, entries.length - 1), Math.max(0, start() + delta));
        anchor = entries[lastOffset]?.id;
        following = false;
        anchorMissing = false;
        invalidate();
        if (delta < 0 && lastOffset === 0) void requestHistory("older");
      }
      return {
        ...Object.fromEntries(
          entries
            .filter((entry) => entry.kind !== "user" && entry.kind !== "tool")
            .flatMap((entry) =>
              splitMarkdownBlocks(entry.content).flatMap((segment) =>
                segment.kind === "code"
                  ? [
                      [
                        transcriptCopyCommandId(generation, entry.id, segment.index),
                        () => copyBlock(capturedGeneration, entry, segment.index),
                      ],
                    ]
                  : [],
              ),
            ),
        ),
        ...Object.fromEntries(
          entries
            .filter((entry) => entry.original)
            .map((entry) => [
              `transcript.result.${generation}.${entry.id}`,
              () => {
                if (
                  capturedGeneration === generation &&
                  snapshot.connection === "connected" &&
                  entries.includes(entry)
                )
                  openOriginal?.(entry);
              },
            ]),
        ),
        [`transcript.older.${generation}`]: () => {
          if (capturedGeneration === generation) return requestHistory("older");
          return undefined;
        },
        [`transcript.earlier.${generation}`]: () => move(-1),
        [`transcript.later.${generation}`]: () => move(1),
        [`transcript.live.${generation}`]: () => {
          if (capturedGeneration !== generation) return;
          history = createHistoryWindow();
          pending = false;
          historyRequest++;
          historyMessage = "";
          materialize();
          following = true;
          anchor = undefined;
          anchorMissing = false;
          invalidate();
        },
      };
    },
    revealCapturedEntry(this: void, entry: RuntimeClientSnapshot["transcript"][number]): boolean {
      if (snapshot.connection !== "connected") return false;
      if (!snapshot.transcript.includes(entry)) return false;
      if (!history.read().includesTail) {
        history = createHistoryWindow();
        pending = false;
        historyRequest++;
        materialize();
      }
      const index = entries.indexOf(entry);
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
      const connectionChanged = snapshot.connection !== next.connection;
      if (!sameScope || connectionChanged) {
        generation++;
        history = createHistoryWindow();
        pending = false;
        copyNote = "";
        historyMessage =
          next.connection === "disconnected" ? "Older history unavailable · disconnected" : "";
        if (!sameScope) {
          following = true;
          anchor = undefined;
          anchorMissing = false;
          lastOffset = 0;
        }
      }
      if (!following) lastOffset = start();
      snapshot = next;
      materialize();
      if (!following && !entries.some((entry) => entry.id === anchor)) {
        anchorMissing = true;
        anchor = entries[Math.min(lastOffset, Math.max(0, entries.length - windowSize))]?.id;
      }
      invalidate();
    },
    dispose(): void {
      generation++;
      disposed = true;
    },
  };
}
