/** @jsxImportSource @sytui/react */
import { Button, Input, List, Stack, Text } from "@sytui/react";
import { renderReactLayout } from "../presentation/react-compat.ts";
import {
  createAppSource,
  createControllerSource,
  createInputRef,
  type UIActionContext,
  type UIElement,
} from "sytui";
import { collectSceneNodeIds } from "@sytui/jsx";
import {
  ListController,
  TextInputController,
  createRichTextModel,
  dispatchControllerAction,
  wrapRichTextLines,
} from "sytui/ui";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  parseRecordedMessageSearchPage,
  type RecordedMessageSearchPage,
} from "../../../../packages/runtime/src/sessions/recorded-message-search.ts";
import { isConversationSearchQuery } from "../../../../packages/runtime/src/storage/conversation-search.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { createRecordedMessagesViewer } from "./recorded-messages.tsx";

export interface RecordedMessageSearchContext {
  readonly connectionId: string;
  readonly profileId: string;
  readonly generation: string | number;
  readonly connected: boolean;
  readonly open: boolean;
}
const rowStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
const contextKey = (context: RecordedMessageSearchContext) =>
  JSON.stringify([
    context.connectionId,
    context.profileId,
    context.generation,
    context.connected,
    context.open,
  ]);

function line(text: string, columns: number) {
  const lines = wrapRichTextLines(createRichTextModel([{ text }]), Math.max(1, columns - 1));
  if (lines.length <= 1) return lines[0]?.text ?? "";
  const clipped = wrapRichTextLines(createRichTextModel([{ text }]), Math.max(1, columns - 13));
  return `${clipped[0]?.text ?? ""}… [clipped]`;
}

/** Explicit search of authoritative saved message text; never a replay. */
export function createRecordedMessageSearch(
  getContext: () => RecordedMessageSearchContext,
  peer: Pick<RemoteProfilePeer, "searchRecordedMessages" | "pageRecordedMessages"> | undefined,
  onClose: () => void,
  renderTaskControls?: (columns: number) => UIElement,
) {
  let context = { ...getContext() };
  let key = contextKey(context);
  let revision = 0;
  let disposed = false;
  let closed = false;
  let pending = false;
  let page: RecordedMessageSearchPage | undefined;
  let previous: string[] = [];
  let selected: string | undefined;
  let status = "Enter saved text, then Search.";
  let listId = allocateNodeId();
  let reader: ReturnType<typeof createRecordedMessagesViewer> | undefined;
  let unsubscribeReader: (() => void) | undefined;
  const query = new TextInputController({ maxLength: 256 });
  const queryRef = createInputRef(query);
  const selection = new ListController({
    items: [],
    activeId: null,
    selectedId: null,
    controlled: true,
  });
  const nodes = new Map<string, string>();
  let origins: readonly { commandId: string; nodeId: string }[] = [];
  const actions: Record<string, (action: UIActionContext) => void> = {};
  const available = () => !disposed && !closed && context.open && context.connected;
  const invalidate = () => {
    if (!disposed) appSource.invalidate();
  };
  function closeReader() {
    unsubscribeReader?.();
    unsubscribeReader = undefined;
    const old = reader;
    reader = undefined;
    old?.dispose();
    nodes.clear();
    origins = [];
    invalidate();
  }
  function resetRows() {
    selected = undefined;
    listId = allocateNodeId();
    nodes.clear();
    origins = [];
    selection.setItemsAndState(
      (page?.hits ?? []).map((hit) => ({ id: hit.messageSequence, label: hit.submissionId })),
      { activeId: null, selectedIds: [] },
    );
  }
  function clear() {
    revision++;
    pending = false;
    page = undefined;
    previous = [];
    closeReader();
    resetRows();
  }
  function reconcile() {
    const next = { ...getContext() };
    if (contextKey(next) !== key) {
      context = next;
      key = contextKey(next);
      clear();
      query.setValue("");
      status = "Connection changed; enter saved text, then Search.";
    }
  }
  function node(command: string) {
    let id = nodes.get(command);
    if (!id) {
      id = allocateNodeId();
      nodes.set(command, id);
    }
    return id;
  }
  function trusted(action: UIActionContext, commandId: string) {
    reconcile();
    return (
      !disposed &&
      !closed &&
      !reader &&
      action?.commandId === commandId &&
      (action.inputRoute === "pointer" || action.inputRoute === "keyboard") &&
      origins.some((origin) => origin.commandId === commandId && origin.nodeId === action.nodeId)
    );
  }
  function navigate(action: UIActionContext, command: string) {
    if (!trusted(action, action.commandId) || !available() || pending) return;
    const result = dispatchControllerAction(selection, action, { commandId: command });
    if (!result.ok) return;
    selected = result.value.snapshot.selectedId ?? result.value.snapshot.activeId ?? undefined;
    nodes.delete("read");
    origins = [];
    invalidate();
  }
  const appSource = createAppSource({
    initialState: null,
    render: (_state, renderContext) => {
      reconcile();
      if (reader) return reader.source.render(reader.source.getSnapshot(), renderContext);
      const columns = renderContext?.viewport.columns ?? 80;
      const narrow = columns < 60;
      const chosen = page?.hits.find((hit) => hit.messageSequence === selected);
      const button = (command: string, label: string, disabled = false) => (
        <Button
          id={node(command)}
          label={label}
          commandId={`recordedMessageSearch.${command}`}
          disabled={disabled}
          style={rowStyle}
        >
          {label}
        </Button>
      );
      const layout = renderReactLayout(
        <Stack direction="column" gap={0} className="grow min-h-0">
          <Text text="Search saved messages" style={rowStyle} />
          <Text
            text={
              narrow
                ? "Literal, case-sensitive saved text only"
                : "Literal, case-sensitive user/assistant text across saved sessions"
            }
            style={rowStyle}
          />
          <Input
            controller={query}
            label="Saved text query"
            disabled={!available()}
            style={rowStyle}
          />
          <Stack
            direction={narrow ? "column" : "row"}
            gap={0}
            style={{ layout: { height: { kind: "cells", value: narrow ? 5 : 1 }, padding: 0 } }}
          >
            {button("search", "Search", !available())}
            {button("previous", "Previous page", !available() || pending || !previous.length)}
            {button("next", "Next page", !available() || pending || !page?.nextCursor)}
            {button("read", "Read selected", !available() || pending || !chosen)}
            {button("close", "Close", disposed || closed)}
          </Stack>
          {renderTaskControls ? <Stack id="recorded-task-controls" /> : null}
          <Text text={line(status, columns)} style={rowStyle} />
          <Text
            text={`${page?.hits.length ?? 0} hits · newest message first · read-only`}
            style={rowStyle}
          />
          <List
            id={listId}
            label="Saved message matches"
            controller={selection}
            maxVisibleItems={8}
            focusAllItems
            scrollCommandId="recordedMessageSearch.scroll"
            items={(page?.hits ?? []).map((hit, index) => ({
              id: hit.messageSequence,
              label: line(
                `${hit.identity.sessionId} · ${hit.kind} · ${hit.messageSequence}`,
                columns,
              ),
              commandId: `recordedMessageSearch.row.${index}`,
            }))}
            style={{
              layout: { height: { kind: "fraction", weight: 1 }, minHeight: 1, padding: 0 },
            }}
            partStyles={{ item: { style: rowStyle } }}
          />
          <Text
            text={line(
              chosen
                ? `Identity: ${chosen.identity.runtimeId}/${chosen.identity.historyId}/${chosen.identity.sessionId}`
                : "Select a match to inspect its provenance.",
              columns,
            )}
            style={rowStyle}
          />
          <Text
            text={line(
              chosen
                ? `Profile: ${chosen.profileId} · Submission: ${chosen.submissionId}`
                : "No automatic read or replay.",
              columns,
            )}
            style={rowStyle}
          />
          <Text
            text={line(
              chosen
                ? `Admission: ${chosen.admissionSequence} · Message: ${chosen.messageSequence} · ${chosen.kind}`
                : "Message text only; title search is separate.",
              columns,
            )}
            style={rowStyle}
          />
          <Text
            text={line(
              chosen
                ? `Excerpt${chosen.excerptTruncated ? " [stored excerpt clipped]" : ""}: ${chosen.excerpt}`
                : "",
              columns,
            )}
            style={rowStyle}
          />
        </Stack>,
        renderTaskControls ? { "recorded-task-controls": renderTaskControls(columns) } : {},
      );
      // Input attachments belong to the retained source, not the stateless React root.
      const root = {
        ...layout,
        children: layout.children.map((child) =>
          child.kind === "input" && child.props["label"] === "Saved text query"
            ? queryRef.attach(child)
            : child,
        ),
      };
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
              Object.hasOwn(actions, binding.commandId) &&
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
  const source = createControllerSource({ controllers: { query, selection }, source: appSource });
  let draft = query.snapshot.value;
  const unsubscribeQuery = query.subscribe(() => {
    const next = query.snapshot.value;
    if (next === draft) return;
    draft = next;
    if (page || pending) {
      clear();
      status = "Query changed; Search to read matching saved text.";
    }
    invalidate();
  });
  async function search(cursor: string | undefined, history: string[]) {
    reconcile();
    if (!available()) return;
    const text = query.snapshot.value;
    if (!isConversationSearchQuery(text)) {
      clear();
      status = "Use 1–256 UTF-8 bytes, nonblank, without NUL.";
      invalidate();
      return;
    }
    const requestPeer = peer;
    const method = requestPeer?.searchRecordedMessages;
    const expectedScope = cursor === undefined ? undefined : page?.scope;
    clear();
    if (!method) {
      status = "Search unsupported by this connection.";
      invalidate();
      return;
    }
    const requestContext = { ...context };
    const requestKey = contextKey(requestContext);
    const requestRevision = ++revision;
    pending = true;
    status = "Searching authoritative saved text…";
    invalidate();
    const current = () => {
      reconcile();
      return (
        available() &&
        key === requestKey &&
        revision === requestRevision &&
        query.snapshot.value === text &&
        peer === requestPeer
      );
    };
    try {
      const value = await Promise.resolve().then(() =>
        current() ? method.call(requestPeer, text, cursor) : undefined,
      );
      if (!current()) return;
      const parsed = parseRecordedMessageSearchPage(value);
      if (
        !parsed ||
        parsed.query !== text ||
        (cursor !== undefined && parsed.cursor !== cursor) ||
        (expectedScope &&
          (parsed.scope.runtimeId !== expectedScope.runtimeId ||
            parsed.scope.historyId !== expectedScope.historyId))
      )
        status = "Invalid saved search response; Search to retry.";
      else {
        page = parsed;
        previous = history;
        status = parsed.hits.length
          ? "Select a match; Read selected opens explicit Load."
          : "No saved message text matches this literal query.";
      }
    } catch {
      if (!current()) return;
      status = "Saved search failed; Search to retry.";
    }
    if (!current()) return;
    pending = false;
    resetRows();
    invalidate();
  }
  function close() {
    if (disposed || closed) return;
    closed = true;
    clear();
    query.setValue("");
    invalidate();
    onClose();
  }
  for (const command of ["search", "previous", "next", "read", "close"])
    actions[`recordedMessageSearch.${command}`] = (action) => {
      if (!trusted(action, `recordedMessageSearch.${command}`)) return;
      if (command === "close") {
        close();
        return;
      }
      if (!available()) return;
      if (command === "search") {
        void search(undefined, []);
        return;
      }
      if (pending) return;
      if (command === "next" && page?.nextCursor)
        void search(page.nextCursor, [...previous, page.cursor]);
      if (command === "previous" && previous.length)
        void search(previous[previous.length - 1], previous.slice(0, -1));
      if (command === "read") {
        const hit = page?.hits.find((entry) => entry.messageSequence === selected);
        if (!hit) return;
        const captured = { ...hit, identity: { ...hit.identity } };
        reader = createRecordedMessagesViewer(
          () => {
            const currentContext = { ...getContext() };
            return {
              ...currentContext,
              identity: captured.identity,
              submissionId: captured.submissionId,
              expectedProfileId: captured.profileId,
              expectedAdmissionSequence: captured.admissionSequence,
              open: currentContext.open && !disposed && !closed && Boolean(reader),
            };
          },
          peer,
          closeReader,
          renderTaskControls,
        );
        unsubscribeReader = reader.source.subscribe(invalidate);
        origins = [];
        invalidate();
      }
    };
  for (let index = 0; index < 8; index++)
    actions[`recordedMessageSearch.row.${index}`] = (action) =>
      navigate(action, "selection.select");
  for (const command of [
    "selection.previous",
    "selection.next",
    "selection.first",
    "selection.last",
  ])
    actions[command] = (action) => navigate(action, command);
  actions["recordedMessageSearch.scroll"] = (action) =>
    navigate(
      action,
      (action.pointer?.deltaRow ?? action.pointer?.dy ?? 0) > 0
        ? "selection.next"
        : "selection.previous",
    );
  for (const command of ["load", "previous", "next", "close", "up", "down", "scroll"] as const)
    actions[`recordedMessages.${command}`] = (action) => {
      reconcile();
      if (available()) reader?.actions[`recordedMessages.${command}`](action);
    };
  return {
    source,
    actions,
    close,
    refresh: () => {
      reconcile();
      reader?.refresh();
      invalidate();
    },
    reopen: () => {
      if (!disposed) {
        closed = false;
        clear();
        reconcile();
        invalidate();
      }
    },
    getActionOrigins: () => {
      reconcile();
      return reader?.getActionOrigins() ?? origins;
    },
    dispose: () => {
      if (!disposed) {
        clear();
        disposed = true;
        unsubscribeQuery();
        source.dispose();
        query.dispose();
        selection.dispose();
      }
    },
  };
}
