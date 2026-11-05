/** @jsxImportSource @sytui/react */
import { Button, Menu, Stack, Text } from "@sytui/react";
import { ListController } from "sytui/ui";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  parseSessionCatalogRow,
  type SessionCatalogRow,
  type SessionMetadataValues,
} from "../../../../packages/protocol/src/session-catalog.ts";
import { createReactView, type ReactView } from "../presentation/react-bridge.tsx";
import { allocateNodeId } from "../presentation/node-id.ts";
import { listNavigation } from "../presentation/list-navigation.ts";
import { OwnActions, resolveFrom, type ViewAction } from "../presentation/owned-actions.tsx";
import type { RecordedLibraryContext, RecordedLibraryPendingMetadata } from "./library.tsx";

export interface BulkSessionMetadataContext extends RecordedLibraryContext {
  readonly open: boolean;
}
export interface BulkSessionMetadataView {
  readonly source: ReactView<null>;
  dispose(): void;
}
type Outcome =
  | "ready"
  | "not-attempted"
  | "pending"
  | "updated"
  | "unchanged"
  | "conflict"
  | "unavailable"
  | "unknown"
  | "readback";
interface Entry {
  readonly id: string;
  readonly slot: number;
  row: SessionCatalogRow;
  outcome: Outcome;
  blocked: boolean;
}
type Operation = "pin" | "unpin" | "archive" | "restore";
const nav = listNavigation("bulkMetadata", "session rows");
const rowStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
const contextKey = (context: BulkSessionMetadataContext) =>
  JSON.stringify([
    context.connectionId,
    context.profileId,
    context.generation,
    context.connected,
    context.open,
  ]);

/** Per-row CAS is intentional: partial success is retained, never represented as an atomic batch. */
export function createBulkSessionMetadata(options: {
  readonly getContext: () => BulkSessionMetadataContext;
  readonly rows: readonly SessionCatalogRow[];
  readonly peer: Pick<RemoteProfilePeer, "getSessionMetadata" | "updateSessionMetadata">;
  readonly pending: Map<string, RecordedLibraryPendingMetadata>;
  readonly onClose: (refresh: boolean) => void;
}): BulkSessionMetadataView {
  if (options.rows.length > 32)
    throw new TypeError("bulk selection requires a bounded catalogue page");
  const context = { ...options.getContext() };
  const key = contextKey(context);
  const entries: Entry[] = options.rows.map((row, index) => ({
    id: allocateNodeId(),
    slot: index,
    row: parseSessionCatalogRow(row),
    outcome: "ready",
    blocked: false,
  }));
  const identities = new Set<string>();
  for (const entry of entries) {
    const identity = JSON.stringify(entry.row.identity);
    const first = entries[0]?.row.identity;
    if (
      identities.has(identity) ||
      (first &&
        (first.runtimeId !== entry.row.identity.runtimeId ||
          first.historyId !== entry.row.identity.historyId))
    )
      throw new TypeError("bulk selection requires one exact history page");
    identities.add(identity);
  }
  const sourceKey = (row: SessionCatalogRow) =>
    JSON.stringify([
      context.connectionId,
      row.identity.runtimeId,
      row.identity.historyId,
      row.identity.sessionId,
    ]);
  for (const entry of entries)
    if (options.pending.has(sourceKey(entry.row))) {
      entry.blocked = true;
      entry.outcome = "unknown";
    }
  const selection = new ListController({
    items: entries.map((entry) => ({ id: entry.id, label: entry.row.identity.sessionId })),
    selectionMode: "multiple",
    selectedIds: [],
    controlled: true,
  });
  const menuId = allocateNodeId();
  const nodes = new Map<string, string>();
  const actions: Record<string, ViewAction> = {};
  let disposed = false;
  let closed = false;
  let busy = false;
  let cancelRemaining = false;
  let attempted = false;
  let status = "Select checkboxes; changes require an explicit bulk action.";
  const current = () =>
    !disposed &&
    !closed &&
    context.open &&
    context.connected &&
    contextKey(options.getContext()) === key;
  const selected = () =>
    entries.filter((entry) => selection.snapshot.selectedIds.includes(entry.id));
  const invalidate = () => {
    if (!disposed) source.invalidate();
  };
  function node(command: string): string {
    let id = nodes.get(command);
    if (!id) {
      id = allocateNodeId();
      nodes.set(command, id);
    }
    return id;
  }
  function deselect(entry: Entry): void {
    if (current())
      selection.setSelectedIds(selection.snapshot.selectedIds.filter((id) => id !== entry.id));
  }
  async function apply(operation: Operation): Promise<void> {
    if (!current() || busy || !options.peer.updateSessionMetadata) return;
    const targets = selected().map((entry) => ({ entry, row: entry.row }));
    if (
      !targets.length ||
      targets.some(({ entry }) => entry.blocked || options.pending.has(sourceKey(entry.row)))
    )
      return;
    busy = true;
    cancelRemaining = false;
    for (const { entry } of targets) entry.outcome = "not-attempted";
    status = "Applying exact selected preferences; completed rows will be unselected.";
    invalidate();
    for (const { entry, row } of targets) {
      if (cancelRemaining || !current()) break;
      const values: SessionMetadataValues = {
        title: row.metadata.title,
        pinned: operation === "pin" ? true : operation === "unpin" ? false : row.metadata.pinned,
        archived:
          operation === "archive" ? true : operation === "restore" ? false : row.metadata.archived,
      };
      const targetKey = sourceKey(row);
      const pending = { revision: row.metadata.revision, values, unknown: false };
      options.pending.set(targetKey, pending);
      entry.outcome = "pending";
      attempted = true;
      invalidate();
      try {
        const result = await options.peer.updateSessionMetadata(
          row.identity.sessionId,
          row.metadata.revision,
          values,
        );
        if (options.pending.get(targetKey) === pending) options.pending.delete(targetKey);
        if (result.status === "not-found") {
          entry.outcome = "unavailable";
          entry.blocked = true;
        } else if (result.status === "conflict") {
          entry.outcome = "conflict";
          entry.blocked = true;
        } else {
          entry.row = { ...row, metadata: result.metadata };
          entry.outcome = result.status;
          entry.blocked = false;
          deselect(entry);
        }
      } catch {
        if (options.pending.get(targetKey) === pending)
          options.pending.set(targetKey, { ...pending, unknown: true });
        entry.outcome = "unknown";
        entry.blocked = true;
      }
      if (current()) invalidate();
    }
    if (current()) {
      busy = false;
      status = cancelRemaining
        ? "Remaining rows not attempted; completed changes were not rolled back."
        : "Bulk attempt settled; read back unresolved selected rows before another write.";
      invalidate();
    }
  }
  async function readback(): Promise<void> {
    if (!current() || busy || !options.peer.getSessionMetadata) return;
    const targets = selected();
    if (!targets.length) return;
    busy = true;
    cancelRemaining = false;
    status = "Reading current selected values; no write is retried.";
    invalidate();
    for (const entry of targets) {
      if (cancelRemaining || !current()) break;
      try {
        const metadata = await options.peer.getSessionMetadata(entry.row.identity.sessionId);
        if (!current()) break;
        if (metadata === null) {
          entry.outcome = "unavailable";
          entry.blocked = true;
        } else {
          entry.row = { ...entry.row, metadata };
          entry.outcome = "readback";
          entry.blocked = false;
          options.pending.delete(sourceKey(entry.row));
        }
      } catch {
        if (current()) {
          entry.outcome = "unknown";
          entry.blocked = true;
        }
      }
      if (current()) invalidate();
    }
    if (current()) {
      busy = false;
      status =
        "Current values read; earlier unknown write outcomes are not inferred. Next change is explicit.";
      invalidate();
    }
  }
  function step(command: "selection.previous" | "selection.next"): void {
    if (!current() || busy) return;
    selection.dispatch({ kind: "command", commandId: command });
    invalidate();
  }
  const source = createReactView({
    initialState: null,
    controllers: { selection },
    render: (_state, renderContext) => {
      const columns = renderContext.viewport.columns;
      const rows = renderContext.viewport.rows;
      const narrow = columns < 60;
      const chosen = selected();
      const unavailable = !current();
      const blocked = chosen.some(
        (entry) => entry.blocked || options.pending.has(sourceKey(entry.row)),
      );
      const button = (command: string, label: string, disabled: boolean) => {
        return (
          <Button
            id={node(command)}
            label={label}
            commandId={`bulkMetadata.${command}`}
            disabled={disabled}
            style={rowStyle}
          >
            {label}
          </Button>
        );
      };
      const count = (outcome: Outcome) =>
        entries.filter((entry) => entry.outcome === outcome).length;
      return (
        <OwnActions resolve={resolveFrom(actions)}>
          <Stack direction="column" gap={0} className="grow min-h-0">
            <Text text="Select session preferences" className="bold" style={rowStyle} />
            <Text
              text={`This page only: ${chosen.length} selected of ${entries.length}`}
              style={rowStyle}
            />
            <Text
              text="Back/page changes discard selection, not completed writes."
              style={rowStyle}
            />
            <Menu
              id={menuId}
              label="Select saved sessions"
              controller={selection}
              columns={columns}
              bindings={nav.bindings}
              maxVisibleItems={Math.max(1, Math.min(32, rows - (narrow ? 12 : 9)))}
              items={entries.map((entry) => ({
                id: entry.id,
                label: `${entry.outcome === "ready" ? "" : `[${entry.outcome}] `}${entry.row.metadata.title ?? entry.row.identity.sessionId}`,
                kind: "checkbox" as const,
                checked: selection.snapshot.selectedIds.includes(entry.id),
                disabled: busy || unavailable,
                commandId: `bulkMetadata.row.${entry.slot}`,
              }))}
              style={{
                layout: {
                  height: {
                    kind: "cells",
                    value: Math.max(1, Math.min(32, rows - (narrow ? 12 : 9))),
                  },
                  padding: 0,
                },
              }}
              partStyles={{
                root: { style: { layout: { padding: 0 } } },
                item: { style: rowStyle },
              }}
            />
            <Stack direction={narrow ? "column" : "row"} gap={0}>
              <Stack direction="row" gap={1} style={rowStyle}>
                {button("select-page", "Select page", unavailable || busy || entries.length === 0)}
                {button("clear", "Clear selection", unavailable || busy || chosen.length === 0)}
              </Stack>
              <Stack direction="row" gap={1} style={rowStyle}>
                {button("previous", "Previous row", unavailable || busy || entries.length === 0)}
                {button("next", "Next row", unavailable || busy || entries.length === 0)}
              </Stack>
            </Stack>
            <Stack direction={narrow ? "column" : "row"} gap={0}>
              <Stack direction="row" gap={1} style={rowStyle}>
                {button(
                  "pin",
                  "Pin selected",
                  unavailable ||
                    busy ||
                    blocked ||
                    !chosen.length ||
                    !options.peer.updateSessionMetadata,
                )}
                {button(
                  "unpin",
                  "Unpin selected",
                  unavailable ||
                    busy ||
                    blocked ||
                    !chosen.length ||
                    !options.peer.updateSessionMetadata,
                )}
              </Stack>
              <Stack direction="row" gap={1} style={rowStyle}>
                {button(
                  "archive",
                  "Archive selected",
                  unavailable ||
                    busy ||
                    blocked ||
                    !chosen.length ||
                    !options.peer.updateSessionMetadata,
                )}
                {button(
                  "restore",
                  "Restore selected",
                  unavailable ||
                    busy ||
                    blocked ||
                    !chosen.length ||
                    !options.peer.updateSessionMetadata,
                )}
              </Stack>
            </Stack>
            <Stack direction={narrow ? "column" : "row"} gap={0}>
              <Stack direction="row" gap={1} style={rowStyle}>
                {button(
                  "readback",
                  "Read back selected",
                  unavailable || busy || !chosen.length || !options.peer.getSessionMetadata,
                )}
                {button("cancel", "Cancel remaining", unavailable || !busy || cancelRemaining)}
              </Stack>
              <Stack direction="row" gap={1} style={rowStyle}>
                {button("close", "Back to library", false)}
              </Stack>
            </Stack>
            <Text
              text={
                unavailable ? "Source/context changed; no further metadata calls allowed." : status
              }
              style={rowStyle}
            />
            <Text
              text={`Done ${count("updated") + count("unchanged")} · conflict ${count("conflict")} · unknown ${count("unknown")}`}
              style={rowStyle}
            />
            <Text
              text={`Not attempted ${count("not-attempted")} · unavailable ${count("unavailable")}`}
              style={rowStyle}
            />
          </Stack>
        </OwnActions>
      );
    },
  });
  for (const entry of entries) {
    actions[`bulkMetadata.row.${entry.slot}`] = () => {
      if (!current() || busy) return;
      selection.focus(entry.id);
      const ids = selection.snapshot.selectedIds;
      selection.setSelectedIds(
        ids.includes(entry.id) ? ids.filter((id) => id !== entry.id) : [...ids, entry.id],
      );
      invalidate();
    };
  }
  actions["bulkMetadata.select-page"] = () => {
    if (!current() || busy) return;
    selection.setSelectedIds(entries.map((entry) => entry.id));
    invalidate();
  };
  actions["bulkMetadata.clear"] = () => {
    if (!current() || busy) return;
    selection.setSelectedIds([]);
    invalidate();
  };
  for (const operation of ["pin", "unpin", "archive", "restore"] as const)
    actions[`bulkMetadata.${operation}`] = () => apply(operation);
  actions["bulkMetadata.readback"] = () => readback();
  actions["bulkMetadata.cancel"] = () => {
    if (!current() || !busy) return;
    cancelRemaining = true;
    status = "Finishing current call; remaining rows will not be attempted.";
    invalidate();
  };
  actions["bulkMetadata.close"] = () => {
    if (!current()) return;
    closed = true;
    cancelRemaining = true;
    options.onClose(attempted);
  };
  actions["bulkMetadata.previous"] = () => step("selection.previous");
  actions["bulkMetadata.next"] = () => step("selection.next");
  Object.assign(
    actions,
    nav.handlers(
      selection,
      () => current() && !busy,
      () => invalidate(),
    ),
  );
  return {
    source,
    dispose() {
      if (disposed) return;
      disposed = true;
      closed = true;
      cancelRemaining = true;
      source.dispose();
      selection.dispose();
    },
  };
}
