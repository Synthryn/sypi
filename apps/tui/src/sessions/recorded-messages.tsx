/** @jsxImportSource @sytui/react */
import { Button, RichText, ScrollArea, Stack, Text } from "@sytui/react";
import { renderReactLayout } from "../presentation/react-compat.ts";
import { createAppSource, type UIActionContext, type UIElement } from "sytui";
import { collectSceneNodeIds } from "@sytui/jsx";
import { createActionBinding, createRichTextModel, wrapRichTextLines } from "sytui/ui";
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
  renderTaskControls?: (columns: number) => UIElement,
) {
  let context = captureContext();
  let key = contextKey(context);
  let revision = 0;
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
  let origins: readonly Readonly<{ commandId: string; nodeId: string }>[] = [];
  function captureContext(): RecordedMessagesContext {
    const value = getContext();
    return { ...value, identity: { ...value.identity } };
  }
  function clear() {
    revision++;
    pending = false;
    result = undefined;
    previous = [];
    line = 0;
    nodes.clear();
    origins = [];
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
  function trusted(action: UIActionContext | undefined, command: string) {
    reconcile();
    return (
      !disposed &&
      !closed &&
      (command === "close" || command === "previous" || available()) &&
      action !== undefined &&
      (action.inputRoute === "keyboard" || action.inputRoute === "pointer") &&
      action.commandId === `recordedMessages.${command}` &&
      origins.some(
        (origin) => origin.commandId === action.commandId && origin.nodeId === action.nodeId,
      )
    );
  }
  const source = createAppSource({
    initialState: null,
    render: (_state, renderContext) => {
      reconcile();
      const columns = renderContext?.viewport.columns ?? 80;
      const rows = renderContext?.viewport.rows ?? 24;
      // The range has its own row; the optional task-control slot reserves one more.
      const bodyRows = Math.max(1, rows - 8 - Number(Boolean(renderTaskControls)));
      const viewport = `${columns}:${rows}`;
      // A resized node must not reuse the preceding viewport's applied placement.
      if (bodyViewport !== viewport) {
        nodes.delete("scroll");
        bodyViewport = viewport;
      }
      const scrollNode = node("scroll");
      const measured = renderContext?.measuredScrollFor?.(scrollNode);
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
      const lines = paragraphs.flatMap((text) =>
        wrapRichTextLines(createRichTextModel([{ text }]), Math.max(1, columns - 1)),
      );
      lineCount = lines.length;
      line = Math.min(line, Math.max(0, lineCount - capacity));
      const button = (action: string, label: string, disabled = false) => (
        <Button
          id={node(action)}
          label={label}
          commandId={`recordedMessages.${action}`}
          disabled={disabled}
          style={rowStyle}
        >
          {label}
        </Button>
      );
      const root = renderReactLayout(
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
          {renderTaskControls ? <Stack id="recorded-task-controls" /> : null}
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
                  .map((entry) => ({ kind: "paragraph" as const, runs: entry.spans })),
              ]}
            />
          </ScrollArea>
        </Stack>,
        renderTaskControls ? { "recorded-task-controls": renderTaskControls(columns) } : {},
      );
      const captured: { commandId: string; nodeId: string }[] = [];
      function visit(element: UIElement) {
        const bindings = element.props["bindings"];
        if (Array.isArray(bindings))
          for (const binding of bindings) {
            if (
              binding &&
              typeof binding === "object" &&
              "commandId" in binding &&
              typeof binding.commandId === "string" &&
              binding.commandId.startsWith("recordedMessages.") &&
              !("disabled" in binding && binding.disabled === true)
            ) {
              for (const nodeId of collectSceneNodeIds({ ...element, children: [] }))
                captured.push({ commandId: binding.commandId, nodeId });
            }
          }
        for (const child of element.children) visit(child);
      }
      visit(root);
      origins = captured;
      return root;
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
        nodes.clear();
        origins = [];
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
    getActionOrigins: () => {
      reconcile();
      return origins;
    },
    actions: {
      "recordedMessages.load": (action: UIActionContext) => {
        if (trusted(action, "load")) void load();
      },
      "recordedMessages.next": (action: UIActionContext) => {
        if (
          trusted(action, "next") &&
          result?.status === "available" &&
          result.nextCursor &&
          result.cursor &&
          result.submissionId
        )
          void read(result.nextCursor, [...previous, result.cursor], result.submissionId);
      },
      "recordedMessages.previous": (action: UIActionContext) => {
        if (!trusted(action, "previous")) return;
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
      "recordedMessages.close": (action: UIActionContext) => {
        if (trusted(action, "close")) close();
      },
      "recordedMessages.up": (action: UIActionContext) => {
        if (trusted(action, "up")) move(-capacity);
      },
      "recordedMessages.down": (action: UIActionContext) => {
        if (trusted(action, "down")) move(capacity);
      },
      "recordedMessages.scroll": (action: UIActionContext) => {
        if (!trusted(action, "scroll")) return;
        move(
          action.inputRoute === "keyboard"
            ? action.key === "up"
              ? -1
              : action.key === "down"
                ? 1
                : 0
            : (action.pointer?.wheel?.deltaRow ?? action.pointer?.dy ?? 0),
        );
      },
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
