/** @jsxImportSource @sytui/react */
import { Button, List, Stack, Text } from "@sytui/react";
import type { ReactNode } from "react";
import { createReactView } from "../presentation/react-bridge.tsx";
import type { UIActionContext } from "sytui";
import { ListController, dispatchControllerAction } from "sytui/ui";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import {
  parseRecordedAdmissionPage,
  type RecordedAdmissionPage,
} from "../../../../packages/runtime/src/sessions/recorded-admissions.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { listNavigation } from "../presentation/list-navigation.ts";
import {
  OwnActions,
  boundCommand,
  resolveBound,
  type ViewAction,
} from "../presentation/owned-actions.tsx";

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
const nav = listNavigation("recordedAdmissions", "admissions");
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
  renderTaskControls?: (columns: number) => ReactNode,
) {
  const capture = () => {
    const value = getContext();
    return { ...value, identity: { ...value.identity } };
  };
  let context = capture();
  let key = contextKey(context);
  let revision = 0;
  // The rows and context the controls act on; a new set changes every command id.
  let generation = 0;
  let disposed = false;
  let closed = false;
  let pending = false;
  let page: RecordedAdmissionPage | undefined;
  let previous: string[] = [];
  let selected: string | undefined;
  let status = "Refresh to browse canonical admissions.";
  let listId = allocateNodeId();
  const nodes = new Map<string, string>();
  const selection = new ListController({
    items: [],
    activeId: null,
    selectedId: null,
    controlled: true,
  });
  const actions: Record<string, ViewAction> = {};
  const available = () => !disposed && !closed && context.open && context.connected;
  function invalidate() {
    if (!disposed) source.invalidate();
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
    generation++;
    selected = undefined;
    listId = allocateNodeId();
    nodes.clear();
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
  function trusted() {
    reconcile();
    return !disposed && !closed;
  }
  function selectRow(action: UIActionContext) {
    reconcile();
    if (!available() || pending) return;
    const result = dispatchControllerAction(selection, action, { commandId: "selection.select" });
    if (!result.ok) return;
    selected = result.value.snapshot.activeId ?? undefined;
    // A previously captured confirmation cannot confirm a newly selected row.
    nodes.delete("read");
    generation++;
    invalidate();
  }
  Object.assign(
    actions,
    nav.handlers(
      selection,
      () => {
        reconcile();
        return available() && !pending;
      },
      () => {
        selected = selection.snapshot.activeId ?? undefined;
        nodes.delete("read");
        generation++;
        invalidate();
      },
    ),
  );
  const source = createReactView({
    initialState: null,
    controllers: { selection },
    render: (_state, renderContext) => {
      reconcile();
      const columns = renderContext.viewport.columns;
      const narrow = columns < 60;
      const chosen = page?.admissions.find((row) => row.submissionId === selected);
      const button = (command: string, label: string, disabled = false) => {
        return (
          <Button
            id={node(command)}
            label={label}
            commandId={boundCommand(`recordedAdmissions.${command}`, generation)}
            disabled={disabled}
            style={rowStyle}
          >
            {label}
          </Button>
        );
      };
      const items = (page?.admissions ?? []).map((row, index) => {
        const commandId = `recordedAdmissions.row.${index}`;
        actions[commandId] = selectRow;
        return {
          id: row.submissionId,
          label: `Admission ${row.admissionSequence} · ${row.completion} · ${row.profileId}`,
          commandId: boundCommand(commandId, generation),
        };
      });
      return (
        <OwnActions resolve={resolveBound(actions, generation)}>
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
            {renderTaskControls?.(columns)}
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
              scrollCommandId={nav.scrollCommandId}
              bindings={[...nav.bindings, nav.scrollBinding]}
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
          </Stack>
        </OwnActions>
      );
    },
  });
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
  actions["recordedAdmissions.refresh"] = () => {
    if (trusted()) void read(undefined, []);
  };
  actions["recordedAdmissions.next"] = () => {
    if (trusted() && page?.nextCursor) void read(page.nextCursor, [...previous, page.cursor]);
  };
  actions["recordedAdmissions.previous"] = () => {
    if (!trusted()) return;
    if (pending) {
      revision++;
      pending = false;
      status = "Read cancelled; displayed page kept.";
      invalidate();
    } else if (previous.length) void read(previous[previous.length - 1], previous.slice(0, -1));
  };
  actions["recordedAdmissions.close"] = () => {
    if (trusted()) close();
  };
  actions["recordedAdmissions.read"] = () => {
    if (!trusted() || !available() || pending) return;
    const row = page?.admissions.find((entry) => entry.submissionId === selected);
    if (row)
      onSelect({
        identity: { ...context.identity },
        submissionId: row.submissionId,
        profileId: row.profileId,
        admissionSequence: row.admissionSequence,
      });
  };
  return {
    source,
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
