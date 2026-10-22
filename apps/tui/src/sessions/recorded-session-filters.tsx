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
  parseRecordedSessionFilterPage,
  type RecordedSessionFilterPage,
} from "../../../../packages/runtime/src/sessions/recorded-session-filters.ts";
import {
  parseSessionFilter,
  type SessionFilter,
} from "../../../../packages/runtime/src/storage/session-filter-pages.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { createRecordedMessagesViewer } from "./recorded-messages.tsx";

export interface RecordedSessionFiltersContext {
  readonly connectionId: string;
  readonly profileId: string;
  readonly generation: string | number;
  readonly connected: boolean;
  readonly open: boolean;
}
const rowStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
const contextKey = (context: RecordedSessionFiltersContext) =>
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

/** Filter authoritative saved-session metadata; never read or replay implicitly. */
export function createRecordedSessionFilters(
  getContext: () => RecordedSessionFiltersContext,
  peer:
    | Pick<RemoteProfilePeer, "pageFilteredRecordedSessions" | "pageRecordedMessages">
    | undefined,
  onClose: () => void,
  renderTaskControls?: (columns: number) => UIElement,
) {
  let context = { ...getContext() };
  let key = contextKey(context);
  let revision = 0;
  let disposed = false;
  let closed = false;
  let pending = false;
  let page: RecordedSessionFilterPage | undefined;
  let previous: string[] = [];
  let selected: string | undefined;
  let status = "Choose filters, then Apply/Refresh.";
  let recovery: SessionFilter["recovery"] = null;
  let applied: SessionFilter | undefined;
  const recoveries: readonly SessionFilter["recovery"][] = [
    null,
    "pending",
    "outcome-unknown",
    "completed",
    "terminal",
  ];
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
      (page?.sessions ?? []).map((hit) => ({
        id: hit.identity.sessionId,
        label: hit.submissionId,
      })),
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
      recovery = null;
      applied = undefined;
      status = "Connection changed; Apply/Refresh to load saved sessions.";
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
      const chosen = page?.sessions.find((hit) => hit.identity.sessionId === selected);
      const button = (command: string, label: string, disabled = false) => (
        <Button
          id={node(command)}
          label={label}
          commandId={`recordedSessionFilters.${command}`}
          disabled={disabled}
          style={rowStyle}
        >
          {label}
        </Button>
      );
      const layout = renderReactLayout(
        <Stack direction="column" gap={0} className="grow min-h-0">
          <Text text="Filter saved sessions" style={rowStyle} />
          <Text
            text={line("Current recovery records; refresh may change matches.", columns)}
            style={rowStyle}
          />
          <Input
            controller={query}
            label="Saved profile ID (empty means All)"
            disabled={!available()}
            style={rowStyle}
          />
          <Stack
            direction={narrow ? "column" : "row"}
            gap={0}
            style={{ layout: { height: { kind: "cells", value: narrow ? 2 : 1 }, padding: 0 } }}
          >
            {button("recovery.next", `Recovery: ${recovery ?? "All"}`, !available())}
            {button("recovery.previous", "Previous recovery", !available())}
          </Stack>
          <Stack direction="row" gap={0} style={rowStyle}>
            {button("apply", "Apply/Refresh", !available())}
            {button("clear", "Clear All", !available())}
            {button("close", "Close", disposed || closed)}
          </Stack>
          <Stack direction="row" gap={0} style={rowStyle}>
            {button("previous", "Previous", !available() || pending || !previous.length)}
            {button("next", "Next", !available() || pending || !page?.nextCursor)}
            {button(
              "read",
              "Read selected",
              !available() || pending || !chosen || chosen.profileId === null,
            )}
          </Stack>
          {renderTaskControls ? <Stack id="recorded-task-controls" /> : null}
          <Text text={line(status, columns)} style={rowStyle} />
          <Text
            text={line(
              `${page?.sessions.length ?? 0} sessions · latest admission · read-only`,
              columns,
            )}
            style={rowStyle}
          />
          <List
            id={listId}
            label="Filtered saved sessions"
            controller={selection}
            maxVisibleItems={32}
            focusAllItems
            scrollCommandId="recordedSessionFilters.scroll"
            items={(page?.sessions ?? []).map((hit, index) => ({
              id: hit.identity.sessionId,
              label: line(`${hit.identity.sessionId} · ${hit.recovery}`, columns),
              commandId: `recordedSessionFilters.row.${index}`,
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
                : "Select a session to inspect saved provenance.",
              columns,
            )}
            style={rowStyle}
          />
          <Text
            text={line(
              chosen
                ? `Saved profile: ${chosen.profileId ?? "unavailable"} · Submission: ${chosen.submissionId}`
                : "No automatic read or replay.",
              columns,
            )}
            style={rowStyle}
          />
          <Text
            text={line(
              chosen
                ? `Admission: ${chosen.admissionSequence} · Recovery: ${chosen.recovery}`
                : "Empty profile means All; nonempty IDs match exactly.",
              columns,
            )}
            style={rowStyle}
          />
          <Text
            text={line(
              chosen?.profileId === null
                ? "Saved profile missing; metadata only."
                : "Read selected opens a separate explicit Load.",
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
          child.kind === "input" && child.props["label"] === "Saved profile ID (empty means All)"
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
      applied = undefined;
      status = "Filters changed; Apply/Refresh to load matches.";
    }
    invalidate();
  });
  async function search(cursor: string | undefined, history: string[]) {
    reconcile();
    if (!available()) return;
    const filter =
      cursor === undefined
        ? parseSessionFilter({
            profileId: query.snapshot.value === "" ? null : query.snapshot.value,
            recovery,
          })
        : applied;
    if (!filter) {
      clear();
      status = "Profile ID must be 1–256 UTF-8 bytes without NUL.";
      invalidate();
      return;
    }
    const draftValue = query.snapshot.value;
    const draftRecovery = recovery;
    const requestPeer = peer;
    const method = requestPeer?.pageFilteredRecordedSessions;
    const expectedScope = cursor === undefined ? undefined : page?.scope;
    clear();
    if (!method) {
      status = "Session filters unsupported by this connection.";
      invalidate();
      return;
    }
    const requestContext = { ...context };
    const requestKey = contextKey(requestContext);
    const requestRevision = ++revision;
    pending = true;
    status = "Loading authoritative saved session metadata…";
    invalidate();
    const current = () => {
      reconcile();
      return (
        available() &&
        key === requestKey &&
        revision === requestRevision &&
        query.snapshot.value === draftValue &&
        recovery === draftRecovery &&
        peer === requestPeer &&
        requestPeer?.pageFilteredRecordedSessions === method
      );
    };
    try {
      const value = await Promise.resolve().then(() =>
        current() ? method.call(requestPeer, filter, cursor) : undefined,
      );
      if (!current()) return;
      const parsed = parseRecordedSessionFilterPage(value);
      if (
        !parsed ||
        parsed.filter.profileId !== filter.profileId ||
        parsed.filter.recovery !== filter.recovery ||
        (cursor !== undefined && parsed.cursor !== cursor) ||
        (expectedScope &&
          (parsed.scope.runtimeId !== expectedScope.runtimeId ||
            parsed.scope.historyId !== expectedScope.historyId))
      )
        status = "Invalid session filter response; Apply/Refresh to retry.";
      else {
        page = parsed;
        applied = { ...filter };
        previous = history;
        status = parsed.sessions.length
          ? "Select a session; Read selected opens explicit Load."
          : "No saved sessions match these filters.";
      }
    } catch {
      if (!current()) return;
      status = "Session filters failed; Apply/Refresh to retry.";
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
  for (const command of [
    "apply",
    "clear",
    "previous",
    "next",
    "read",
    "close",
    "recovery.next",
    "recovery.previous",
  ])
    actions[`recordedSessionFilters.${command}`] = (action) => {
      if (!trusted(action, `recordedSessionFilters.${command}`)) return;
      if (command === "close") {
        close();
        return;
      }
      if (!available()) return;
      if (command === "clear") {
        clear();
        query.setValue("");
        recovery = null;
        applied = undefined;
        status = "All filters cleared; Apply/Refresh to load all sessions.";
        invalidate();
        return;
      }
      if (command.startsWith("recovery.")) {
        const index = recoveries.indexOf(recovery);
        recovery =
          recoveries[
            (index + (command === "recovery.next" ? 1 : recoveries.length - 1)) % recoveries.length
          ] ?? null;
        clear();
        applied = undefined;
        status = "Filters changed; Apply/Refresh to load matches.";
        invalidate();
        return;
      }
      if (command === "apply") {
        void search(undefined, []);
        return;
      }
      if (pending) return;
      if (command === "next" && page?.nextCursor)
        void search(page.nextCursor, [...previous, page.cursor]);
      if (command === "previous" && previous.length)
        void search(previous[previous.length - 1], previous.slice(0, -1));
      if (command === "read") {
        const hit = page?.sessions.find((entry) => entry.identity.sessionId === selected);
        if (!hit || hit.profileId === null) return;
        const captured = { ...hit, identity: { ...hit.identity } };
        const savedProfile = hit.profileId;
        reader = createRecordedMessagesViewer(
          () => {
            const currentContext = { ...getContext() };
            return {
              ...currentContext,
              identity: captured.identity,
              submissionId: captured.submissionId,
              expectedProfileId: savedProfile,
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
  for (let index = 0; index < 32; index++)
    actions[`recordedSessionFilters.row.${index}`] = (action) =>
      navigate(action, "selection.select");
  for (const command of [
    "selection.previous",
    "selection.next",
    "selection.first",
    "selection.last",
  ])
    actions[command] = (action) => navigate(action, command);
  actions["recordedSessionFilters.scroll"] = (action) =>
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
