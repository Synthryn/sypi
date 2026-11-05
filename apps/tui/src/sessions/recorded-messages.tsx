/** @jsxImportSource @sytui/react */
import { Button, RichText, ScrollArea, Stack, Text } from "@sytui/react";
import type { ReactNode } from "react";
import { createReactView } from "../presentation/react-bridge.tsx";
import {
  OwnActions,
  boundCommand,
  resolveBound,
  type ViewAction,
} from "../presentation/owned-actions.tsx";
import { createActionBinding } from "sytui/ui";
import { wrapRows } from "../presentation/text-wrap.ts";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import {
  parseRecordedMessagePage,
  type RecordedMessagePage,
} from "../../../../packages/runtime/src/sessions/recorded-messages.ts";
import { allocateNodeId } from "../presentation/node-id.ts";

export interface RecordedMessagesContext {
  readonly identity: EventHistoryIdentity;
  readonly submissionId?: string;
  readonly expectedProfileId?: string;
  readonly expectedAdmissionSequence?: string;
  readonly connectionId: string;
  readonly profileId: string;
  readonly generation: string | number;
  readonly connected: boolean;
  readonly open: boolean;
}
type ReaderPeer = Pick<RemoteProfilePeer, "pageRecordedMessages">;
const rowStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
const scrollBinding = createActionBinding({
  commandId: "recordedMessages.scroll",
  title: "Read saved text lines",
  keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["ArrowDown"] }],
  pointerRoutes: [{ gesture: "scroll", button: null }],
});
const sameIdentity = (a: EventHistoryIdentity, b: EventHistoryIdentity) =>
  a.runtimeId === b.runtimeId && a.historyId === b.historyId && a.sessionId === b.sessionId;
/** The arrow a keyboard dispatch carries, as `up` or `down` whether the host spells it `ArrowUp` or `up`. */
function scrollKey(key: string | undefined): string | undefined {
  return key?.toLowerCase().replace(/^arrow/u, "");
}

function contextKey(value: RecordedMessagesContext) {
  return JSON.stringify([
    value.identity.runtimeId,
    value.identity.historyId,
    value.identity.sessionId,
    value.submissionId,
    value.expectedProfileId,
    value.expectedAdmissionSequence,
    value.connectionId,
    value.profileId,
    value.generation,
    value.connected,
    value.open,
  ]);
}

/** Explicit, read-only inspection of one saved admission, never a replay. */
export function createRecordedMessagesViewer(
  getContext: () => RecordedMessagesContext,
  peer: ReaderPeer | undefined,
  onClose: () => void,
  renderTaskControls?: (columns: number) => ReactNode,
) {
  let context = captureContext();
  let key = contextKey(context);
  let revision = 0;
  // The saved page and context the controls act on; a new one changes every command id.
  let generation = 0;
  let disposed = false;
  let closed = false;
  let pending = false;
  let result: RecordedMessagePage | undefined;
  let previous: string[] = [];
  let line = 0;
  let lineCount = 0;
  let capacity = 1;
  let bodyViewport = "";
  let status = "Load to read this admission's saved text.";
  const nodes = new Map<string, string>();
  function captureContext(): RecordedMessagesContext {
    const value = getContext();
    return { ...value, identity: { ...value.identity } };
  }
  function clear() {
    revision++;
    generation++;
    pending = false;
    result = undefined;
    previous = [];
    line = 0;
    nodes.clear();
    status = "Load to read this admission's saved text.";
  }
  function reconcile() {
    const next = captureContext();
    if (contextKey(next) !== key) {
      context = next;
      key = contextKey(next);
      clear();
      refresh();
    }
  }
  const available = () => !disposed && !closed && context.open && context.connected;
  const refresh = () => {
    if (!disposed) source.invalidate();
  };
  function node(action: string) {
    let id = nodes.get(action);
    if (!id) {
      id = allocateNodeId();
      nodes.set(action, id);
    }
    return id;
  }
  function trusted(command: string) {
    reconcile();
    return !disposed && !closed && (command === "close" || command === "previous" || available());
  }
  const actions: Record<string, ViewAction> = {
    "recordedMessages.load": () => {
      if (trusted("load")) void load();
    },
    "recordedMessages.next": () => {
      if (
        trusted("next") &&
        result?.status === "available" &&
        result.nextCursor &&
        result.cursor &&
        result.submissionId
      )
        void read(result.nextCursor, [...previous, result.cursor], result.submissionId);
    },
    "recordedMessages.previous": () => {
      if (!trusted("previous")) return;
      if (pending) {
        revision++;
        pending = false;
        status = result
          ? "Read cancelled; displayed saved page kept."
          : "Read cancelled; Load to read saved text.";
        refresh();
        return;
      }
      if (previous.length && result?.submissionId)
        void read(previous[previous.length - 1], previous.slice(0, -1), result.submissionId);
    },
    "recordedMessages.close": () => {
      if (trusted("close")) close();
    },
    "recordedMessages.up": () => {
      if (trusted("up")) move(-capacity);
    },
    "recordedMessages.down": () => {
      if (trusted("down")) move(capacity);
    },
    "recordedMessages.scroll": (action) => {
      if (!trusted("scroll")) return;
      move(
        action.inputRoute === "keyboard"
          ? scrollKey(action.key) === "up"
            ? -1
            : scrollKey(action.key) === "down"
              ? 1
              : 0
          : (action.pointer?.wheel?.deltaRow ?? action.pointer?.dy ?? 0),
      );
    },
  };
  const source = createReactView({
    initialState: null,
    render: (_state, renderContext) => {
      reconcile();
      const columns = renderContext.viewport.columns;
      const rows = renderContext.viewport.rows;
      // The range has its own row; the optional task-control slot reserves one more.
      const bodyRows = Math.max(1, rows - 8 - Number(Boolean(renderTaskControls)));
      const viewport = `${columns}:${rows}`;
      // A resized node must not reuse the preceding viewport's applied placement.
      if (bodyViewport !== viewport) {
        nodes.delete("scroll");
        bodyViewport = viewport;
      }
      const scrollNode = node("scroll");
      const measured = renderContext.measuredScrollFor?.(scrollNode);
      const target = measured?.target;
      const placement = target
        ? measured.commit.geometry?.placements.find(
            (candidate) =>
              candidate.node === scrollNode &&
              candidate.node === target.node &&
              candidate.generation === target.generation &&
              candidate.nativeNode === target.nativeNode,
          )
        : undefined;
      const clip = placement?.clippedRect;
      const leadingRows = placement && clip ? Math.max(0, clip.row - placement.contentRect.row) : 0;
      // A presentation viewport is only an estimate; never page past an ancestor's clip.
      capacity = placement
        ? placement.visible && clip
          ? Math.max(
              0,
              Math.min(
                placement.contentRect.row + placement.contentRect.height,
                clip.row + clip.height,
              ) - Math.max(placement.contentRect.row, clip.row),
            )
          : 0
        : 1;
      capacity = Math.min(bodyRows, capacity);
      // Unmeasured nodes show a bounded preview, but one-line steps cannot skip clipped text.
      const displayRows = placement ? capacity : bodyRows;
      const paragraphs =
        result?.status === "available"
          ? [
              `Saved profile: ${result.profileId}`,
              `Submission: ${result.submissionId} · Admission: ${result.admissionSequence}`,
              ...(result.messages.length
                ? result.messages.flatMap((part) => [
                    `${part.kind} · sequence ${part.sequence} · bytes ${part.offset}–${part.offset + new TextEncoder().encode(part.text).length} · final=${part.final}`,
                    part.text,
                  ])
                : ["No saved user or assistant text in this admission."]),
            ]
          : [];
      const lines = paragraphs.flatMap((text) => wrapRows(text, columns - 1));
      lineCount = lines.length;
      line = Math.min(line, Math.max(0, lineCount - capacity));
      const button = (action: string, label: string, disabled = false) => {
        return (
          <Button
            id={node(action)}
            label={label}
            commandId={boundCommand(`recordedMessages.${action}`, generation)}
            disabled={disabled}
            style={rowStyle}
          >
            {label}
          </Button>
        );
      };
      return (
        <OwnActions resolve={resolveBound(actions, generation)}>
          <Stack direction="column" gap={0} className="grow min-h-0">
            <Text text="This admission's saved messages" style={rowStyle} />
            <Text text="Read-only; not full history, request cut or resume." style={rowStyle} />
            <Stack direction="row" gap={1}>
              {button("load", "Load", !available() || pending)}
              {button(
                "previous",
                "Back",
                disposed || closed || (!pending && (!available() || previous.length === 0)),
              )}
              {button("next", "Next", !available() || pending || !result?.nextCursor)}
              {button("close", "Close", disposed || closed)}
            </Stack>
            {renderTaskControls?.(columns)}
            <Text text={status} style={rowStyle} />
            <Stack direction="row" gap={1} style={rowStyle}>
              {button("up", "Up", pending || capacity === 0 || line === 0)}
              {button("down", "Down", pending || capacity === 0 || line + capacity >= lineCount)}
            </Stack>
            <Text
              text={
                placement
                  ? `Lines ${lineCount && capacity ? line + 1 : 0}–${capacity ? Math.min(lineCount, line + capacity) : 0} / ${lineCount}`
                  : `From line ${lineCount ? line + 1 : 0} / ${lineCount} · layout pending`
              }
              style={rowStyle}
            />
            <ScrollArea
              followEnd={false}
              id={scrollNode}
              label="Saved message text lines"
              bindings={[scrollBinding]}
              scrollCommandId="recordedMessages.scroll"
              style={{ layout: { height: { kind: "cells", value: bodyRows }, padding: 0 } }}
            >
              <RichText
                label="Visible saved text"
                columns={Math.max(1, columns - 1)}
                wrap={false}
                gap={0}
                style={{ layout: { height: { kind: "cells", value: bodyRows }, padding: 0 } }}
                partStyles={{ paragraph: { style: rowStyle } }}
                blocks={[
                  ...Array.from({ length: leadingRows }, () => ({
                    kind: "paragraph" as const,
                    runs: [{ text: "" }],
                  })),
                  ...lines
                    .slice(line, line + displayRows)
                    .map((entry) => ({ kind: "paragraph" as const, runs: [{ text: entry }] })),
                ]}
              />
            </ScrollArea>
          </Stack>
        </OwnActions>
      );
    },
  });
  async function read(cursor: string | undefined, history: string[], submissionId?: string) {
    reconcile();
    if (!available() || pending) return;
    const method = peer?.pageRecordedMessages;
    if (!method) {
      status = "Saved message reader unsupported by this connection.";
      refresh();
      return;
    }
    const requestContext = captureContext();
    const requestKey = key;
    const requestRevision = ++revision;
    const selection =
      submissionId === undefined
        ? undefined
        : { submissionId, ...(cursor === undefined ? {} : { cursor }) };
    pending = true;
    status = "Reading saved messages…";
    refresh();
    const current = () => {
      reconcile();
      return available() && key === requestKey && revision === requestRevision;
    };
    try {
      const value = await Promise.resolve().then(() =>
        current() ? method.call(peer, requestContext.identity, selection) : undefined,
      );
      if (!current()) return;
      const parsed = parseRecordedMessagePage(value);
      if (
        !parsed ||
        !sameIdentity(parsed.identity, requestContext.identity) ||
        (parsed.status === "available" &&
          ((submissionId !== undefined && parsed.submissionId !== submissionId) ||
            (requestContext.expectedProfileId !== undefined &&
              parsed.profileId !== requestContext.expectedProfileId) ||
            (requestContext.expectedAdmissionSequence !== undefined &&
              parsed.admissionSequence !== requestContext.expectedAdmissionSequence) ||
            (cursor !== undefined && parsed.cursor !== cursor) ||
            (cursor !== undefined &&
              result?.status === "available" &&
              (parsed.profileId !== result.profileId ||
                parsed.admissionSequence !== result.admissionSequence))))
      ) {
        status = "Invalid saved message response; Load to retry.";
      } else {
        result = parsed;
        generation++;
        nodes.clear();
        previous = history;
        line = 0;
        status =
          parsed.status === "available"
            ? "Saved text only; no replay or draft changes."
            : "Saved admission text unavailable.";
      }
    } catch {
      if (!current()) return;
      status = "Saved messages could not be read; Load to retry.";
    }
    if (!current()) return;
    pending = false;
    refresh();
  }
  function load() {
    reconcile();
    return read(undefined, [], context.submissionId);
  }
  function close() {
    if (disposed || closed) return;
    closed = true;
    clear();
    refresh();
    onClose();
  }
  function move(delta: number) {
    if (pending) return;
    line = Math.max(0, Math.min(Math.max(0, lineCount - capacity), line + delta));
    refresh();
  }
  return {
    source,
    load,
    close,
    refresh: () => {
      reconcile();
      refresh();
    },
    reopen: () => {
      if (!disposed) {
        closed = false;
        clear();
        reconcile();
        refresh();
      }
    },
    dispose() {
      if (!disposed) {
        disposed = true;
        clear();
        source.dispose();
      }
    },
  };
}
