/** @jsxImportSource @sytui/react */
import { Button, List, Stack, Text } from "@sytui/react";
import { renderReactLayout } from "../presentation/react-compat.ts";
import {
  createAppSource,
  createControllerSource,
  type UIActionContext,
  type UIElement,
} from "sytui";
import { collectSceneNodeIds } from "@sytui/jsx";
import { ListController, dispatchControllerAction } from "sytui/ui";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import {
  parseRecordedAdmissionPage,
  type RecordedAdmissionPage,
} from "../../../../packages/runtime/src/sessions/recorded-admissions.ts";
import { allocateNodeId } from "../presentation/node-id.ts";

export interface RecordedAdmissionsContext {
  readonly identity: EventHistoryIdentity;
  readonly profileId: string;
  readonly connectionId: string;
  readonly generation: string | number;
  readonly connected: boolean;
  readonly open: boolean;
}
export interface RecordedAdmissionSelection {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly profileId: string;
  readonly admissionSequence: string;
}
const rowStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
const contextKey = (value: RecordedAdmissionsContext) =>
  JSON.stringify([
    value.identity.runtimeId,
    value.identity.historyId,
    value.identity.sessionId,
    value.profileId,
    value.connectionId,
    value.generation,
    value.connected,
    value.open,
  ]);

/** Metadata only; the selected admission's text must be independently verified by its reader. */
export function createRecordedAdmissionBrowser(
  getContext: () => RecordedAdmissionsContext,
  peer: Pick<RemoteProfilePeer, "pageRecordedAdmissions"> | undefined,
  onSelect: (selection: RecordedAdmissionSelection) => void,
  onClose: () => void,
  renderTaskControls?: (columns: number) => UIElement,
) {
  const capture = () => {
    const value = getContext();
    return { ...value, identity: { ...value.identity } };
  };
  let context = capture();
  let key = contextKey(context);
  let revision = 0;
  let disposed = false;
  let closed = false;
  let pending = false;
  let page: RecordedAdmissionPage | undefined;
  let previous: string[] = [];
  let selected: string | undefined;
  let status = "Refresh to browse canonical admissions.";
  let listId = allocateNodeId();
  const nodes = new Map<string, string>();
  let origins: readonly { commandId: string; nodeId: string }[] = [];
  const selection = new ListController({
    items: [],
    activeId: null,
    selectedId: null,
    controlled: true,
  });
  const actions: Record<string, (action: UIActionContext) => void> = {};
  const available = () => !disposed && !closed && context.open && context.connected;
  function invalidate() {
    if (!disposed) appSource.invalidate();
  }
  function node(command: string) {
    let id = nodes.get(command);
    if (!id) {
      id = allocateNodeId();
      nodes.set(command, id);
    }
    return id;
  }
  function resetRows() {
    selected = undefined;
    listId = allocateNodeId();
    nodes.clear();
    origins = [];
    selection.setItemsAndState(
      (page?.admissions ?? []).map((row) => ({ id: row.submissionId, label: row.submissionId })),
      { activeId: null, selectedIds: [] },
    );
  }
  function clear() {
    revision++;
    pending = false;
    page = undefined;
    previous = [];
    status = "Refresh to browse canonical admissions.";
    resetRows();
  }
  function reconcile() {
    const next = capture();
    if (contextKey(next) !== key) {
      context = next;
      key = contextKey(next);
      clear();
    }
  }
  function trusted(action: UIActionContext, commandId: string) {
    reconcile();
    return (
      !disposed &&
      !closed &&
      action?.commandId === commandId &&
      (action.inputRoute === "pointer" || action.inputRoute === "keyboard") &&
      origins.some((origin) => origin.commandId === commandId && origin.nodeId === action.nodeId)
    );
  }
  function select(action: UIActionContext, commandId: string) {
    reconcile();
    if (!available() || pending || !trusted(action, action.commandId)) return;
    const result = dispatchControllerAction(selection, action, { commandId });
    if (!result.ok) return;
    selected = result.value.snapshot.activeId ?? undefined;
    // A previously captured confirmation cannot confirm a newly selected row.
    nodes.delete("read");
    origins = [];
    invalidate();
  }
  const appSource = createAppSource({
    initialState: null,
    render: (_state, renderContext) => {
      reconcile();
      const columns = renderContext?.viewport.columns ?? 80;
      const narrow = columns < 60;
      const chosen = page?.admissions.find((row) => row.submissionId === selected);
      const button = (command: string, label: string, disabled = false) => (
        <Button
          id={node(command)}
          label={label}
          commandId={`recordedAdmissions.${command}`}
          disabled={disabled}
          style={rowStyle}
        >
          {label}
        </Button>
      );
      const items = (page?.admissions ?? []).map((row, index) => {
        const commandId = `recordedAdmissions.row.${index}`;
        actions[commandId] = (action) => select(action, "selection.select");
        return {
          id: row.submissionId,
          label: `Admission ${row.admissionSequence} · ${row.completion} · ${row.profileId}`,
          commandId,
        };
      });
      const root = renderReactLayout(
        <Stack direction="column" gap={0} className="grow min-h-0">
          <Text text="Canonical saved admissions" style={rowStyle} />
          <Text text="Current markers only; not task status or resumability." style={rowStyle} />
          <Stack
            direction={narrow ? "column" : "row"}
            gap={narrow ? 0 : 1}
            style={{
              layout: {
                ...rowStyle.layout,
                height: { kind: "cells", value: narrow ? 4 : 1 },
                width: { kind: "fraction", weight: 1 },
              },
            }}
          >
            {button("refresh", "Refresh", !available() || pending)}
            {button("previous", "Back", !pending && (!available() || previous.length === 0))}
            {button("next", "Next", !available() || pending || !page?.nextCursor)}
            {button("close", "Close", disposed || closed)}
          </Stack>
          {renderTaskControls ? <Stack id="recorded-task-controls" /> : null}
          <Text text={status} style={rowStyle} />
          <Text
            text={`${page?.admissions.length ?? 0} admissions on this page · newest first`}
            style={rowStyle}
          />
          <List
            id={listId}
            label="Canonical admissions"
            controller={selection}
            maxVisibleItems={32}
            focusAllItems
            scrollCommandId="recordedAdmissions.scroll"
            items={items}
            style={{
              layout: { height: { kind: "fraction", weight: 1 }, minHeight: 1, padding: 0 },
            }}
            partStyles={{ item: { style: rowStyle } }}
          />
          <Text
            text={chosen ? `Stored profile: ${chosen.profileId}` : "No admission selected"}
            style={rowStyle}
          />
          <Text
            text={
              chosen
                ? `Submission: ${chosen.submissionId}`
                : "Select a canonical admission, then Read selected."
            }
            style={rowStyle}
          />
          <Text
            text={
              chosen
                ? `Admission: ${chosen.admissionSequence} · current marker: ${chosen.completion}`
                : "Metadata does not guarantee saved text availability."
            }
            style={rowStyle}
          />
          {button("read", "Read selected", !available() || pending || !chosen)}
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
  const source = createControllerSource({ controllers: { selection }, source: appSource });
  async function read(cursor: string | undefined, history: string[]) {
    reconcile();
    if (!available() || pending) return;
    const method = peer?.pageRecordedAdmissions;
    if (!method) {
      status = "Saved admission browsing unsupported by this connection.";
      invalidate();
      return;
    }
    const requestContext = capture();
    const requestKey = key;
    const requestRevision = ++revision;
    pending = true;
    status = "Reading canonical admission metadata…";
    invalidate();
    const current = () => {
      reconcile();
      return available() && key === requestKey && revision === requestRevision;
    };
    try {
      const value = await Promise.resolve().then(() =>
        current() ? method.call(peer, requestContext.identity, cursor) : undefined,
      );
      if (!current()) return;
      const parsed = parseRecordedAdmissionPage(value);
      if (
        !parsed ||
        parsed.identity.runtimeId !== requestContext.identity.runtimeId ||
        parsed.identity.historyId !== requestContext.identity.historyId ||
        parsed.identity.sessionId !== requestContext.identity.sessionId ||
        (cursor !== undefined && parsed.cursor !== cursor)
      ) {
        page = undefined;
        previous = [];
        status = "Invalid saved admission response; Refresh to retry.";
      } else {
        page = parsed;
        previous = history;
        status = parsed.admissions.length
          ? "Canonical metadata only; text is verified separately."
          : "No canonical admissions saved for this identity.";
      }
    } catch {
      if (!current()) return;
      page = undefined;
      previous = [];
      status = "Saved admissions could not be read; Refresh to retry.";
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
    invalidate();
    onClose();
  }
  actions["recordedAdmissions.refresh"] = (action) => {
    if (trusted(action, "recordedAdmissions.refresh")) void read(undefined, []);
  };
  actions["recordedAdmissions.next"] = (action) => {
    if (trusted(action, "recordedAdmissions.next") && page?.nextCursor)
      void read(page.nextCursor, [...previous, page.cursor]);
  };
  actions["recordedAdmissions.previous"] = (action) => {
    if (!trusted(action, "recordedAdmissions.previous")) return;
    if (pending) {
      revision++;
      pending = false;
      status = "Read cancelled; displayed page kept.";
      invalidate();
    } else if (previous.length) void read(previous[previous.length - 1], previous.slice(0, -1));
  };
  actions["recordedAdmissions.close"] = (action) => {
    if (trusted(action, "recordedAdmissions.close")) close();
  };
  actions["recordedAdmissions.read"] = (action) => {
    if (!trusted(action, "recordedAdmissions.read") || !available() || pending) return;
    const row = page?.admissions.find((entry) => entry.submissionId === selected);
    if (row)
      onSelect({
        identity: { ...context.identity },
        submissionId: row.submissionId,
        profileId: row.profileId,
        admissionSequence: row.admissionSequence,
      });
  };
  for (const command of [
    "selection.previous",
    "selection.next",
    "selection.first",
    "selection.last",
  ])
    actions[command] = (action) => select(action, command);
  actions["recordedAdmissions.scroll"] = (action) =>
    select(
      action,
      (action.pointer?.deltaRow ?? action.pointer?.dy ?? 0) > 0
        ? "selection.next"
        : "selection.previous",
    );
  return {
    source,
    actions,
    close,
    load: () => read(undefined, []),
    refresh: () => {
      reconcile();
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
      return origins;
    },
    dispose: () => {
      if (!disposed) {
        disposed = true;
        clear();
        source.dispose();
        selection.dispose();
      }
    },
  };
}
