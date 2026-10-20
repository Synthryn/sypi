/** @jsxImportSource sytui */

import { createAppSource } from "sytui";
import { Button, Stack, Text, Transcript, type TranscriptEntry } from "sytui/ui";
import type { RuntimeClientSnapshot, RuntimeTranscriptEntry } from "../shell/shell.tsx";

/** Status appears once as the row label, never inside the body text. */
function transcriptRow(entry: RuntimeTranscriptEntry): TranscriptEntry {
  if (entry.kind === "user")
    return { id: entry.id, content: entry.content, kind: "plain", label: "You", role: "user" };
  const outcomeUnknown = entry.title === "outcome unknown" || entry.title === "interrupted work";
  const state =
    entry.status === "running"
      ? " · running"
      : entry.status === "cancelled"
        ? " · stopped"
        : entry.status === "failed"
          ? outcomeUnknown
            ? " · outcome unknown"
            : " · failed"
          : "";
  return {
    id: entry.id,
    content: entry.error === undefined ? entry.content : `${entry.content}\n${entry.error}`,
    kind: entry.kind === "tool" ? "plain" : "markdown",
    label: `Assistant${state}`,
    role: entry.kind === "assistant" ? "assistant" : entry.kind === "tool" ? "tool" : "system",
  };
}

function sameScope(left: RuntimeClientSnapshot, right: RuntimeClientSnapshot): boolean {
  return (
    left.profile.id === right.profile.id &&
    left.projection.identity.runtimeId === right.projection.identity.runtimeId &&
    left.projection.identity.historyId === right.projection.identity.historyId &&
    left.projection.identity.sessionId === right.projection.identity.sessionId
  );
}

/** Presentation of captured entries only; it never requests or replays history. */
export function createTranscriptNavigation(initial: RuntimeClientSnapshot) {
  let snapshot = initial;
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

  function actions() {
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
      source.invalidate();
    }
    return {
      [`transcript.earlier.${generation}`]: () => move(-1),
      [`transcript.later.${generation}`]: () => move(1),
      [`transcript.live.${generation}`]: () => {
        if (capturedGeneration !== generation) return;
        following = true;
        anchor = undefined;
        anchorMissing = false;
        source.invalidate();
      },
    };
  }

  function view(columns: number, rows: number) {
    const compact = columns < 40 || rows < 12;
    windowSize = compact ? 1 : Math.max(1, Math.min(3, Math.floor((rows - 3) / 4)));
    const offset = start();
    const total = snapshot.transcript.length;
    const last = Math.min(total, offset + windowSize);
    if (columns < 26 || rows < 4) {
      return <Text text="Resize to read transcript" />;
    }
    const buttonStyle = {
      layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 },
    };
    return (
      <Stack direction="column" gap={0} className="col overflow-clip">
        <Stack direction="row" gap={1} className="row">
          <Button
            label="Earlier entries"
            commandId={`transcript.earlier.${generation}`}
            disabled={offset === 0}
            style={buttonStyle}
          >
            Earlier
          </Button>
          <Button
            label="Later entries"
            commandId={`transcript.later.${generation}`}
            disabled={last >= total}
            style={buttonStyle}
          >
            Later
          </Button>
          <Button
            label="Follow live tail"
            commandId={`transcript.live.${generation}`}
            disabled={following}
            style={buttonStyle}
          >
            Live
          </Button>
        </Stack>
        <Text
          tone="muted"
          text={
            anchorMissing
              ? total === 0
                ? "Reading entry unavailable; no captured entries"
                : "Reading entry unavailable; nearest captured entry"
              : total === 0
                ? "No captured entries"
                : `${following ? "Live" : "Reading"} ${offset + 1}–${last}/${total}${!following && last < total ? " · newer captured entries" : ""}`
          }
        />
        <Transcript
          columns={columns}
          entries={snapshot.transcript.slice(offset, offset + windowSize).map(transcriptRow)}
          maxMaterialized={windowSize}
          label="Captured transcript"
          emptyLabel="No captured messages"
        />
      </Stack>
    );
  }

  const source = createAppSource({
    initialState: null,
    render: (_state, context) =>
      view(context?.viewport.columns ?? 80, context?.viewport.rows ?? 24),
  });

  return {
    source,
    view,
    get actions() {
      return actions();
    },
    revealCapturedEntry(entry: RuntimeClientSnapshot["transcript"][number]): boolean {
      if (snapshot.connection !== "connected") return false;
      const index = snapshot.transcript.indexOf(entry);
      if (index < 0) return false;
      anchor = entry.id;
      lastOffset = index;
      following = false;
      anchorMissing = false;
      source.invalidate();
      return true;
    },
    updateSnapshot(next: RuntimeClientSnapshot): void {
      if (!sameScope(snapshot, next)) {
        generation++;
        following = true;
        anchor = undefined;
        anchorMissing = false;
        lastOffset = 0;
      } else {
        // Reconnect keeps the reading position but invalidates old input closures.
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
      source.invalidate();
    },
    dispose(): void {
      generation++;
      source.dispose();
    },
  };
}
