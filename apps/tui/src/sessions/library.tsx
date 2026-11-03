/** @jsxImportSource @sytui/react */
import type { ReactNode } from "react";
import { Button, Input, List, RichText, Stack, Text } from "@sytui/react";
import {
  createControlledReactView,
  type ControlledReactViewSource,
} from "../presentation/react-bridge.tsx";
import type { UIActionContext } from "sytui";
import {
  ListController,
  TextInputController,
  createRichTextModel,
  dispatchControllerAction,
  wrapRichTextLines,
} from "sytui/ui";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createHash } from "node:crypto";
import {
  DEFAULT_SESSION_CATALOG_QUERY,
  SESSION_CATALOG_RECOVERIES,
  prepareSessionMetadataValues,
  prepareSessionCatalogQuery,
  type SessionCatalogPage,
  type SessionCatalogQuery,
  type SessionCatalogRow,
  type SessionMetadata,
  type SessionMetadataValues,
} from "../../../../packages/protocol/src/session-catalog.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import {
  parseRecordedReplyPreview,
  type RecordedReplyPreview,
} from "../../../../packages/runtime/src/sessions/recorded-reply.ts";
import { collectSceneNodeIds } from "@sytui/jsx";
import { createRecordedMessagesViewer } from "./recorded-messages.tsx";
import { createRecordedSessionFilters } from "./recorded-session-filters.tsx";
import { createRecordedMessageSearch } from "./recorded-message-search.tsx";
import {
  createRecordedAdmissionBrowser,
  type RecordedAdmissionSelection,
} from "./recorded-admissions.tsx";
import { allocateNodeId } from "../presentation/node-id.ts";
import { createBulkSessionMetadata, type BulkSessionMetadataView } from "./bulk-metadata.tsx";

type RecordedSessionPeer = Pick<
  RemoteProfilePeer,
  | "pageSessionCatalog"
  | "getSessionMetadata"
  | "updateSessionMetadata"
  | "previewRecordedReply"
  | "pageRecordedMessages"
  | "pageRecordedAdmissions"
  | "searchRecordedMessages"
  | "pageFilteredRecordedSessions"
>;

interface RecordedReplyRequest {
  readonly identity: EventHistoryIdentity;
  readonly context: RecordedLibraryContext;
  readonly peer: RecordedSessionPeer;
}

type RecordedReplyState =
  | { readonly kind: "pending"; readonly request: RecordedReplyRequest }
  | {
      readonly kind: "result";
      readonly request: RecordedReplyRequest;
      readonly value: RecordedReplyPreview;
    }
  | { readonly kind: "unsupported" | "invalid" | "error"; readonly request: RecordedReplyRequest };

export interface RecordedLibraryContext {
  readonly connectionId: string;
  readonly profileId: string;
  readonly generation: string | number;
  readonly connected: boolean;
}

export interface RecordedLibraryNameDraft {
  readonly text: string;
  readonly baseline: SessionMetadata;
}
export interface RecordedLibraryPendingMetadata {
  readonly revision: string;
  readonly values: SessionMetadataValues;
  readonly unknown: boolean;
}
export interface RecordedLibraryState {
  readonly names: Map<string, RecordedLibraryNameDraft>;
  readonly queries: Map<string, SessionCatalogQuery>;
  readonly pending: Map<string, RecordedLibraryPendingMetadata>;
}
export type RecordedLibraryAction = (action?: UIActionContext) => void | Promise<void>;
export type RecordedLibraryCommand =
  | "library.bulk"
  | "library.refresh"
  | "library.next"
  | "library.previous"
  | "library.close"
  | "library.select"
  | "library.preview"
  | "library.messages"
  | "library.admissions"
  | "library.message-search"
  | "library.session-filters"
  | "library.scroll"
  | "selection.previous"
  | "selection.next"
  | "selection.first"
  | "selection.last"
  | "recordedMessages.load"
  | "recordedMessages.next"
  | "recordedMessages.previous"
  | "recordedMessages.close"
  | "recordedMessages.up"
  | "recordedMessages.down"
  | "recordedMessages.scroll"
  | "library.details"
  | "library.metadata.save"
  | "library.metadata.discard"
  | "library.metadata.rebase"
  | "library.metadata.pin"
  | "library.metadata.archive"
  | "library.metadata.reload"
  | "library.metadata.back"
  | "library.query.profile"
  | "library.query.recovery"
  | "library.query.view"
  | "library.query.pinned"
  | "library.query.order";
export interface RecordedLibraryActions extends Readonly<
  Record<RecordedLibraryCommand, RecordedLibraryAction>
> {
  readonly [command: string]: RecordedLibraryAction;
  readonly "library.preview": () => void;
  readonly "library.close": () => void;
}

export interface RecordedLibrarySelection {
  readonly query: SessionCatalogQuery;
  readonly identity: EventHistoryIdentity;
}

export interface RecordedSessionLibrary {
  readonly source: ControlledReactViewSource;
  readonly actions: RecordedLibraryActions;
  openSelection(selection: RecordedLibrarySelection): Promise<void>;
  updateContext(context: RecordedLibraryContext, peer: RecordedSessionPeer | undefined): void;
  dispose(): void;
}
const metadataKinds = ["save", "discard", "rebase", "pin", "archive", "reload"] as const;
type MetadataKind = (typeof metadataKinds)[number];
interface MetadataTarget {
  readonly row: SessionCatalogRow;
  readonly context: RecordedLibraryContext;
  readonly ids: Readonly<Record<MetadataKind, string>>;
  readonly draft: RecordedLibraryNameDraft | undefined;
}
const label = (identity: EventHistoryIdentity) =>
  `${identity.runtimeId} / ${identity.historyId} / ${identity.sessionId}`;
// List selection titles are bounded; retain complete identities outside row labels.
const rowLabel = (identity: EventHistoryIdentity) =>
  [identity.runtimeId, identity.historyId, identity.sessionId]
    .map((field) => {
      const points = Array.from(field);
      if (points.length <= 32) return field;
      return `${points.slice(0, 15).join("")}…${points.slice(-15).join("")}`;
    })
    .join(" / ");
const sameIdentity = (left: EventHistoryIdentity, right: EventHistoryIdentity) =>
  left.runtimeId === right.runtimeId &&
  left.historyId === right.historyId &&
  left.sessionId === right.sessionId;
function displayLine(text: string, columns: number) {
  const width = Math.max(1, columns - 1);
  const fits = (candidate: string) =>
    wrapRichTextLines(createRichTextModel([{ text: candidate }]), width).length <= 1;
  if (fits(text)) return { text, truncated: false };
  // Word wrapping moves an overlong identifier to the next row and would leave only its label;
  // keep the longest code-point prefix that still occupies one row so the identity stays visible.
  const characters = Array.from(text);
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(characters.slice(0, middle).join(""))) low = middle;
    else high = middle - 1;
  }
  return { text: `${characters.slice(0, low).join("")}…`, truncated: true };
}
const rowStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };

/** Execution remains read-only; user-owned catalogue preferences use separate CAS operations. */
export function createRecordedSessionLibrary(
  initialContext: RecordedLibraryContext,
  initialPeer: RecordedSessionPeer | undefined,
  onClose: () => void,
  state: RecordedLibraryState = { names: new Map(), queries: new Map(), pending: new Map() },
): RecordedSessionLibrary {
  const listId = allocateNodeId();
  let context = initialContext;
  let peer = initialPeer;
  let disposed = false;
  let closed = false;
  let revision = 0;
  let previewRevision = 0;
  let loading = false;
  let status = "Use Refresh to browse recorded identities";
  let page: SessionCatalogPage | undefined;
  let query = state.queries.get(initialContext.connectionId) ?? DEFAULT_SESSION_CATALOG_QUERY;
  let visibleRows: readonly {
    id: string;
    identity: EventHistoryIdentity;
    row: SessionCatalogRow;
  }[] = [];
  let metadataRow: SessionCatalogRow | undefined;
  let bulk: BulkSessionMetadataView | undefined;
  let unsubscribeBulk: (() => void) | undefined;
  let bulkGeneration = 0;
  let metadataBusy = false;
  let metadataMissing = false;
  let metadataTouched = false;
  let publishedMetadata: MetadataTarget | undefined;
  let metadataControls: { key: string; ids: Record<MetadataKind, string> } | undefined;
  const nameInput = new TextInputController({ maxLength: 512 });
  const detailsId = allocateNodeId();
  let cursor: string | undefined;
  let previous: (string | undefined)[] = [];
  let selected: EventHistoryIdentity | undefined;
  let recordedReply: RecordedReplyState | undefined;
  let messages: ReturnType<typeof createRecordedMessagesViewer> | undefined;
  let unsubscribeMessages: (() => void) | undefined;
  let entryId = allocateNodeId();
  let entryOrigins: readonly string[] = [];
  let admissionEntryId = allocateNodeId();
  let admissionEntryOrigins: readonly string[] = [];
  let admissions: ReturnType<typeof createRecordedAdmissionBrowser> | undefined;
  let unsubscribeAdmissions: (() => void) | undefined;
  let selectedAdmission: RecordedAdmissionSelection | undefined;
  let messageSearch: ReturnType<typeof createRecordedMessageSearch> | undefined;
  let unsubscribeMessageSearch: (() => void) | undefined;
  let searchEntryId = allocateNodeId();
  let searchEntryOrigins: readonly string[] = [];
  let searchGeneration = 0;
  let sessionFilters: ReturnType<typeof createRecordedSessionFilters> | undefined;
  let unsubscribeSessionFilters: (() => void) | undefined;
  let filtersEntryId = allocateNodeId();
  let filtersEntryOrigins: readonly string[] = [];
  let filtersGeneration = 0;
  function closeBulk() {
    bulkGeneration++;
    unsubscribeBulk?.();
    unsubscribeBulk = undefined;
    const instance = bulk;
    bulk = undefined;
    instance?.dispose();
    if (!disposed) source.invalidate();
  }
  function forwardBulk(command: string, action: UIActionContext | undefined) {
    if (!action || !bulk || disposed || closed) return;
    return bulk.actions[command]?.(action);
  }
  function closeSessionFilters() {
    filtersGeneration++;
    unsubscribeSessionFilters?.();
    unsubscribeSessionFilters = undefined;
    const instance = sessionFilters;
    sessionFilters = undefined;
    filtersEntryId = allocateNodeId();
    filtersEntryOrigins = [];
    instance?.dispose();
    if (!disposed) source.invalidate();
  }
  function forwardFilters(command: string, action: UIActionContext | undefined) {
    if (!action) return;
    if (!sessionFilters || disposed || closed) return;
    sessionFilters.actions[command]?.(action);
  }
  function closeMessageSearch() {
    searchGeneration++;
    unsubscribeMessageSearch?.();
    unsubscribeMessageSearch = undefined;
    const instance = messageSearch;
    messageSearch = undefined;
    searchEntryId = allocateNodeId();
    searchEntryOrigins = [];
    instance?.dispose();
    if (!disposed) source.invalidate();
  }
  function forwardSearch(command: string, action: UIActionContext | undefined) {
    if (!action) return;
    if (!messageSearch || disposed || closed) return;
    messageSearch.actions[command]?.(action);
  }
  function closeAdmissions() {
    closeMessages();
    unsubscribeAdmissions?.();
    unsubscribeAdmissions = undefined;
    const instance = admissions;
    admissions = undefined;
    selectedAdmission = undefined;
    admissionEntryId = allocateNodeId();
    admissionEntryOrigins = [];
    instance?.dispose();
    if (!disposed) source.invalidate();
  }
  function closeMessages() {
    unsubscribeMessages?.();
    unsubscribeMessages = undefined;
    const instance = messages;
    messages = undefined;
    selectedAdmission = undefined;
    entryId = allocateNodeId();
    entryOrigins = [];
    instance?.dispose();
    if (!disposed) source.invalidate();
  }
  function forwardMessages(
    command: keyof ReturnType<typeof createRecordedMessagesViewer>["actions"],
    action: UIActionContext | undefined,
  ) {
    if (!action) return;
    if (sessionFilters) {
      forwardFilters(command, action);
      return;
    }
    if (messageSearch) {
      forwardSearch(command, action);
      return;
    }
    if (!messages || disposed || closed) return;
    messages.actions[command](action);
  }
  function forwardAdmissions(command: string, action: UIActionContext | undefined) {
    if (!action) return;
    if (!admissions || messages || messageSearch || sessionFilters || disposed || closed) return;
    admissions.actions[command]?.(action);
  }
  // Register the bounded row commands before any child render or host action-map copy.
  const admissionActions: Record<string, RecordedLibraryAction> = {};
  const filtersActions: Record<string, RecordedLibraryAction> = {};
  for (const command of [
    "apply",
    "clear",
    "previous",
    "next",
    "read",
    "close",
    "scroll",
    "recovery.next",
    "recovery.previous",
    ...Array.from({ length: 32 }, (_, index) => `row.${index}`),
  ]) {
    const commandId = `recordedSessionFilters.${command}`;
    filtersActions[commandId] = (action) => forwardFilters(commandId, action);
  }
  const searchActions: Record<string, RecordedLibraryAction> = {};
  for (const command of [
    "search",
    "previous",
    "next",
    "read",
    "close",
    "scroll",
    ...Array.from({ length: 8 }, (_, index) => `row.${index}`),
  ]) {
    const commandId = `recordedMessageSearch.${command}`;
    searchActions[commandId] = (action) => forwardSearch(commandId, action);
  }
  for (const command of [
    "refresh",
    "previous",
    "next",
    "close",
    "read",
    "scroll",
    ...Array.from({ length: 32 }, (_, index) => `row.${index}`),
  ]) {
    const commandId = `recordedAdmissions.${command}`;
    admissionActions[commandId] = (action) => forwardAdmissions(commandId, action);
  }
  const bulkActions: Record<string, RecordedLibraryAction> = {};
  for (const command of [
    "select-page",
    "clear",
    "pin",
    "unpin",
    "archive",
    "restore",
    "readback",
    "cancel",
    "close",
    "previous",
    "next",
    ...Array.from({ length: 32 }, (_, index) => `row.${index}`),
  ]) {
    const id = `bulkMetadata.${command}`;
    bulkActions[id] = (action) => forwardBulk(id, action);
  }
  const filter = new TextInputController({ maxLength: 256 });
  filter.setValue(query.title);
  const selection = new ListController({
    items: [],
    activeId: null,
    selectedId: null,
    controlled: true,
  });
  const available = () =>
    !disposed && !closed && context.connected && Boolean(peer?.pageSessionCatalog);
  const visible = () => visibleRows;
  const nameKey = (identity: EventHistoryIdentity) =>
    JSON.stringify([
      context.connectionId,
      identity.runtimeId,
      identity.historyId,
      identity.sessionId,
    ]);
  function titleLabel(row: SessionCatalogRow): string {
    return `${row.metadata.pinned ? "Pinned · " : ""}${row.metadata.archived ? "Archived · " : ""}${row.metadata.title ?? rowLabel(row.identity)}`;
  }
  function updateRows() {
    visibleRows = (page?.sessions ?? []).map((row) => ({
      id: `recorded-${createHash("sha256")
        .update(
          JSON.stringify([
            context.connectionId,
            row.identity.runtimeId,
            row.identity.historyId,
            row.identity.sessionId,
          ]),
        )
        .digest("hex")}`,
      identity: row.identity,
      row,
    }));
    selection.setItemsAndState(
      visibleRows.map(({ id, row }) => ({ id, label: titleLabel(row) })),
      { activeId: null, selectedIds: [] },
    );
    source.invalidate();
  }
  function loadName(): void {
    if (!metadataRow) return;
    nameInput.setValue(
      state.names.get(nameKey(metadataRow.identity))?.text ?? metadataRow.metadata.title ?? "",
    );
  }
  function metadataTarget(
    action: UIActionContext | undefined,
    kind: MetadataKind,
  ): MetadataTarget | undefined {
    const target = publishedMetadata;
    if (
      !action ||
      !target ||
      bulk ||
      !metadataRow ||
      metadataBusy ||
      !available() ||
      (action.inputRoute !== "keyboard" && action.inputRoute !== "pointer") ||
      action.commandId !== `library.metadata.${kind}` ||
      action.nodeId !== target.ids[kind] ||
      target.context.connectionId !== context.connectionId ||
      target.context.profileId !== context.profileId ||
      target.context.generation !== context.generation ||
      !sameIdentity(target.row.identity, metadataRow.identity) ||
      target.row.metadata.revision !== metadataRow.metadata.revision
    )
      return undefined;
    return target;
  }
  function metadataCurrent(
    captured: RecordedLibraryContext,
    request: number,
    identity: EventHistoryIdentity,
  ): boolean {
    return (
      request === revision &&
      available() &&
      metadataRow !== undefined &&
      sameIdentity(metadataRow.identity, identity) &&
      captured.connectionId === context.connectionId &&
      captured.profileId === context.profileId &&
      captured.generation === context.generation
    );
  }
  async function changeMetadata(
    action: UIActionContext | undefined,
    kind: "save" | "pin" | "archive",
  ) {
    const target = metadataTarget(action, kind);
    const requestPeer = peer;
    if (!target || !requestPeer?.updateSessionMetadata || metadataMissing) return;
    const key = nameKey(target.row.identity);
    if (state.pending.has(key) || (kind === "save" && !target.draft)) return;
    let values: SessionMetadataValues;
    try {
      values = prepareSessionMetadataValues({
        title: kind === "save" ? (target.draft?.text ?? null) : target.row.metadata.title,
        pinned: kind === "pin" ? !target.row.metadata.pinned : target.row.metadata.pinned,
        archived: kind === "archive" ? !target.row.metadata.archived : target.row.metadata.archived,
      });
    } catch {
      status = "Invalid name · use at most512 UTF-8 bytes without control characters";
      source.invalidate();
      return;
    }
    const expectedRevision =
      kind === "save"
        ? (target.draft?.baseline.revision ?? target.row.metadata.revision)
        : target.row.metadata.revision;
    const pending = { revision: expectedRevision, values, unknown: false };
    state.pending.set(key, pending);
    const request = ++revision;
    metadataBusy = true;
    status = "Saving session preferences";
    source.invalidate();
    try {
      const result = await requestPeer.updateSessionMetadata(
        target.row.identity.sessionId,
        expectedRevision,
        values,
      );
      if (state.pending.get(key) === pending) state.pending.delete(key);
      if (result.status !== "not-found" && result.status !== "conflict") {
        const draft = state.names.get(key);
        if (kind === "save" && draft === target.draft) state.names.delete(key);
        else if (draft?.baseline.revision === target.row.metadata.revision)
          state.names.set(key, { ...draft, baseline: result.metadata });
      }
      if (!metadataCurrent(target.context, request, target.row.identity)) return;
      if (result.status === "not-found") {
        metadataMissing = true;
        status = "Recorded session unavailable · name draft retained";
      } else {
        metadataRow = { ...target.row, metadata: result.metadata };
        metadataTouched = true;
        status =
          result.status === "conflict"
            ? "Conflict · current saved values shown; name draft kept. Use current revision or discard."
            : "Session preferences saved · execution and retention unchanged";
        loadName();
      }
    } catch {
      if (state.pending.get(key) === pending) state.pending.set(key, { ...pending, unknown: true });
      if (metadataCurrent(target.context, request, target.row.identity))
        status = "Save outcome unknown · draft retained. Read back details before another change.";
    } finally {
      if (metadataCurrent(target.context, request, target.row.identity)) {
        metadataBusy = false;
        source.invalidate();
      }
    }
  }
  async function readMetadata(action: UIActionContext | undefined) {
    const target = metadataTarget(action, "reload");
    const requestPeer = peer;
    if (!target || !requestPeer?.getSessionMetadata) return;
    const key = nameKey(target.row.identity);
    const request = ++revision;
    metadataBusy = true;
    status = "Reading current session preferences";
    source.invalidate();
    try {
      const metadata = await requestPeer.getSessionMetadata(target.row.identity.sessionId);
      if (!metadataCurrent(target.context, request, target.row.identity)) return;
      state.pending.delete(key);
      metadataMissing = metadata === null;
      if (metadata === null) status = "Recorded session unavailable · name draft retained";
      else {
        metadataRow = { ...target.row, metadata };
        const draft = state.names.get(key);
        if (draft && (draft.text.trim() || null) === metadata.title) state.names.delete(key);
        loadName();
        status = "Current preferences read · earlier write outcome is not inferred";
      }
    } catch {
      if (metadataCurrent(target.context, request, target.row.identity))
        status = "Readback failed · draft and uncertain outcome retained";
    } finally {
      if (metadataCurrent(target.context, request, target.row.identity)) {
        metadataBusy = false;
        source.invalidate();
      }
    }
  }
  // Which surface the latest render chose decides what the tree it produced says about entry origins.
  let frame: "main" | "elsewhere" = "elsewhere";
  let frameHasSelection = false;
  const source = createControlledReactView({
    initialState: null,
    controllers: { filter, selection, nameInput },
    render: (_state, renderContext) => {
      frame = "elsewhere";
      const nested = bulk ?? sessionFilters ?? messageSearch ?? messages ?? admissions;
      if (nested) return <nested.source.Component viewport={renderContext.viewport} />;
      const columns = renderContext.viewport.columns;
      const rows = renderContext.viewport.rows;
      if (metadataRow) {
        const row = metadataRow;
        const key = nameKey(row.identity);
        const draft = state.names.get(key);
        const targetKey = JSON.stringify([
          key,
          context.profileId,
          context.generation,
          row.metadata.revision,
        ]);
        if (metadataControls?.key !== targetKey) {
          metadataControls = {
            key: targetKey,
            ids: {
              save: allocateNodeId(),
              discard: allocateNodeId(),
              rebase: allocateNodeId(),
              pin: allocateNodeId(),
              archive: allocateNodeId(),
              reload: allocateNodeId(),
            },
          };
        }
        publishedMetadata = { row, context: { ...context }, ids: metadataControls.ids, draft };
        const blocked = metadataBusy || metadataMissing || state.pending.has(key) || !available();
        const stale = draft !== undefined && draft.baseline.revision !== row.metadata.revision;
        return (
          <Stack direction="column" gap={0} className="grow min-h-0">
            <Text text="Session details" className="bold" style={rowStyle} />
            <Text
              text={displayLine(`Stored: ${label(row.identity)}`, columns).text}
              style={rowStyle}
            />
            <Text
              text={
                displayLine(`Saved name: ${row.metadata.title ?? "(identity fallback)"}`, columns)
                  .text
              }
              style={rowStyle}
            />
            <Input
              label="Session name"
              controller={nameInput}
              disabled={metadataBusy || metadataMissing || !available()}
              style={rowStyle}
            />
            <Text
              text={draft ? "Name draft not saved" : "Name matches saved preference"}
              style={rowStyle}
            />
            <Stack direction="row" gap={1} style={rowStyle}>
              <Button
                id={metadataControls.ids.save}
                label="Save name"
                commandId="library.metadata.save"
                disabled={blocked || !draft || stale || !peer?.updateSessionMetadata}
                style={rowStyle}
              >
                Save name
              </Button>
              <Button
                id={metadataControls.ids.discard}
                label="Discard name"
                commandId="library.metadata.discard"
                disabled={metadataBusy || !draft}
                style={rowStyle}
              >
                Discard name
              </Button>
            </Stack>
            {stale ? (
              <Button
                id={metadataControls.ids.rebase}
                label="Use current revision"
                commandId="library.metadata.rebase"
                disabled={blocked}
                style={rowStyle}
              >
                Use current revision
              </Button>
            ) : null}
            <Stack direction="row" gap={1} style={rowStyle}>
              <Button
                id={metadataControls.ids.pin}
                label={row.metadata.pinned ? "Unpin session" : "Pin session"}
                commandId="library.metadata.pin"
                disabled={blocked || !peer?.updateSessionMetadata}
                style={rowStyle}
              >
                {row.metadata.pinned ? "Unpin session" : "Pin session"}
              </Button>
              <Button
                id={metadataControls.ids.archive}
                label={row.metadata.archived ? "Restore session" : "Archive session"}
                commandId="library.metadata.archive"
                disabled={blocked || !peer?.updateSessionMetadata}
                style={rowStyle}
              >
                {row.metadata.archived ? "Restore session" : "Archive session"}
              </Button>
            </Stack>
            <Button
              id={metadataControls.ids.reload}
              label="Read back details"
              commandId="library.metadata.reload"
              disabled={metadataBusy || !available() || !peer?.getSessionMetadata}
              style={rowStyle}
            >
              Read back details
            </Button>
            <Text
              text={`Pinned: ${row.metadata.pinned ? "yes" : "no"} · archived: ${row.metadata.archived ? "yes" : "no"} · revision: ${row.metadata.revision}`}
              style={rowStyle}
            />
            <Text text="Library preferences only; no run or grant change." style={rowStyle} />
            <Text text="Archive does not delete; pin does not change retention." style={rowStyle} />
            <Text text={displayLine(status, columns).text} style={rowStyle} />
            <Stack direction="row" gap={1} style={rowStyle}>
              <Button label="Back to library" commandId="library.metadata.back" style={rowStyle}>
                Back to library
              </Button>
              <Button label="Close" commandId="library.close" style={rowStyle}>
                Close
              </Button>
            </Stack>
          </Stack>
        );
      }
      publishedMetadata = undefined;
      const compact = columns < 80 || rows <= 24;
      const toolbarRows = columns < 60 ? 2 : 1;
      // Selected line plus action rows; narrow terminals give each entry button its own row.
      const selectionRows = columns < 60 ? 4 : 3;
      const queryRows = columns < 60 ? 3 : columns < 80 ? 2 : 1;
      // Short terminals drop the informational notice so previews keep their excerpt rows.
      const readOnlyNotice = rows >= 20;
      const hasList = Boolean(page && !loading && available());
      // The page count is informational unless it reports that nothing matched.
      const identityCount = hasList && (rows >= 20 || visible().length === 0);
      const hasSelection = Boolean(selected && available());
      const searchNotice = hasList && !recordedReply;
      const boundedResults = hasList && (page?.truncated || (page?.sessions.length ?? 0) > 32);
      const previewResult = recordedReply?.kind === "result" ? recordedReply.value : undefined;
      const previewLines =
        previewResult?.status === "available"
          ? wrapRichTextLines(
              createRichTextModel([{ text: previewResult.text ?? "" }]),
              Math.max(1, columns - 2),
            )
          : [];
      const selectedLine = selected
        ? displayLine(`Selected identity: ${label(selected)} · metadata only`, columns)
        : undefined;
      const provenance =
        recordedReply?.kind === "result"
          ? [
              displayLine(
                `Request profile: ${recordedReply.request.context.profileId}`,
                columns - 2,
              ),
              displayLine(
                `Stored profile: ${recordedReply.value.profileId ?? "unknown"}`,
                columns - 2,
              ),
              displayLine(
                `Submission: ${recordedReply.value.submissionId ?? "unknown"}`,
                columns - 2,
              ),
              displayLine(
                `Admission: ${recordedReply.value.admissionSequence ?? "unknown"}`,
                columns - 2,
              ),
            ]
          : [];
      const pendingProfile =
        recordedReply?.kind === "pending"
          ? displayLine(`Request profile: ${recordedReply.request.context.profileId}`, columns)
          : undefined;
      const previewStatusRows =
        recordedReply?.kind === "result" || recordedReply?.kind === "pending"
          ? 2
          : recordedReply
            ? 1
            : 0;
      // Every display/control row below is one cell; reserve a real List viewport.
      const fixedRows =
        1 + // heading
        Number(columns < 60) + // narrow heading keeps its entry buttons on their own row
        Number(readOnlyNotice) +
        1 + // filter
        toolbarRows +
        queryRows +
        1 + // paging status
        Number(searchNotice) +
        (hasSelection ? selectionRows + previewStatusRows + provenance.length : 0) +
        Number(identityCount) +
        Number(boundedResults);
      const bodyCapacity = Math.max(1, Math.min(3, rows - fixedRows - Number(hasList)));
      const excerptTruncated =
        previewResult?.status === "available" &&
        (previewResult.truncated || previewLines.length > bodyCapacity);
      const excerptLines = previewLines.slice(
        0,
        Math.max(1, Math.min(3, rows - fixedRows - Number(hasList) - Number(excerptTruncated))),
      );
      // Bound group flow too: clipped hard-break content must not reserve extra rows.
      const previewRows =
        previewStatusRows + provenance.length + excerptLines.length + Number(excerptTruncated);
      const maxVisibleItems = Math.max(
        1,
        Math.min(32, rows - fixedRows - excerptLines.length - Number(excerptTruncated)),
      );
      if (rows < 10) {
        entryOrigins = [];
        admissionEntryOrigins = [];
        searchEntryOrigins = [];
        filtersEntryOrigins = [];
        return (
          <Stack direction="column" gap={0} className="grow min-h-0">
            <Text text="Recorded session identities" className="bold" style={rowStyle} />
            <Text
              text="Resize to 60×18 to browse; page, filter and selection are kept."
              style={rowStyle}
            />
            <Button label="Close" commandId="library.close" style={rowStyle}>
              Close
            </Button>
          </Stack>
        );
      }
      const readButton = (
        <Button id={entryId} label="Read messages" commandId="library.messages" style={rowStyle}>
          Read messages
        </Button>
      );
      const admissionButton = (
        <Button
          id={admissionEntryId}
          label="Choose saved admission"
          commandId="library.admissions"
          style={rowStyle}
        >
          {columns < 60 ? "Choose admission" : "Choose saved admission"}
        </Button>
      );
      const searchButton = (
        <Button
          id={searchEntryId}
          label="Search saved messages"
          commandId="library.message-search"
          style={rowStyle}
          disabled={disposed || closed || !context.connected}
        >
          {columns < 80 ? "Search text" : "Search saved messages"}
        </Button>
      );
      const filtersButton = (
        <Button
          id={filtersEntryId}
          label="Filter recorded sessions"
          commandId="library.session-filters"
          style={rowStyle}
          disabled={disposed || closed || !context.connected}
        >
          {columns < 80 ? "Filters" : "Filter recorded sessions"}
        </Button>
      );
      frame = "main";
      frameHasSelection = hasSelection;
      return (
        <Stack direction="column" gap={0} className="grow min-h-0">
          {columns < 60 ? (
            // Narrow terminals keep both entry buttons visible below the title.
            <>
              <Text text="Library" className="bold" style={rowStyle} />
              <Stack direction="row" gap={1} style={rowStyle}>
                {searchButton}
                {filtersButton}
              </Stack>
            </>
          ) : (
            <Stack direction="row" gap={1} style={rowStyle}>
              <Text text="Recorded session identities" className="bold" style={rowStyle} />
              {searchButton}
              {filtersButton}
            </Stack>
          )}
          {readOnlyNotice ? (
            <Text text="Saved-session preferences; no attach, resume or replay." style={rowStyle} />
          ) : null}
          <Input
            style={rowStyle}
            controller={filter}
            label="Search session titles"
            disabled={!available() || loading}
          />
          {(() => {
            const profileButton = (
              <Button
                label={
                  query.profileId === null
                    ? "Profiles: all"
                    : query.profileId === context.profileId
                      ? "Profile: current"
                      : "Profile: saved"
                }
                commandId="library.query.profile"
                disabled={!available() || loading}
                style={rowStyle}
              >
                {query.profileId === null
                  ? "Profiles: all"
                  : query.profileId === context.profileId
                    ? "Profile: current"
                    : "Profile: saved"}
              </Button>
            );
            const stateButton = (
              <Button
                label={`State: ${query.recovery === null ? "all" : query.recovery === "outcome-unknown" ? "unknown" : query.recovery}`}
                commandId="library.query.recovery"
                disabled={!available() || loading}
                style={rowStyle}
              >{`State: ${query.recovery === null ? "all" : query.recovery === "outcome-unknown" ? "unknown" : query.recovery}`}</Button>
            );
            const viewButton = (
              <Button
                label={`View: ${query.view}`}
                commandId="library.query.view"
                disabled={!available() || loading}
                style={rowStyle}
              >{`View: ${query.view}`}</Button>
            );
            const pinnedButton = (
              <Button
                label={query.pinnedOnly ? "Pinned: only" : "Pinned: any"}
                commandId="library.query.pinned"
                disabled={!available() || loading}
                style={rowStyle}
              >
                {query.pinnedOnly ? "Pinned: only" : "Pinned: any"}
              </Button>
            );
            const orderButton = (
              <Button
                label={`Order: ${query.order}`}
                commandId="library.query.order"
                disabled={!available() || loading}
                style={rowStyle}
              >{`Order: ${query.order}`}</Button>
            );
            const row = (...buttons: ReactNode[]) => (
              <Stack direction="row" gap={1} style={rowStyle}>
                {buttons}
              </Stack>
            );
            if (queryRows === 1)
              return row(profileButton, stateButton, viewButton, pinnedButton, orderButton);
            if (queryRows === 2)
              return (
                <Stack direction="column" gap={0}>
                  {row(profileButton, stateButton, viewButton)}
                  {row(pinnedButton, orderButton)}
                </Stack>
              );
            return (
              <Stack direction="column" gap={0}>
                {row(profileButton, stateButton)}
                {row(viewButton, pinnedButton)}
                {orderButton}
              </Stack>
            );
          })()}
          {columns < 60 ? (
            // Narrow terminals keep paging and exit controls on two rows.
            <>
              <Stack direction="row" gap={1} style={rowStyle}>
                <Button
                  label="Refresh"
                  commandId="library.refresh"
                  disabled={!available() || loading}
                  style={rowStyle}
                >
                  Refresh
                </Button>
                <Button
                  style={rowStyle}
                  label="Previous"
                  commandId="library.previous"
                  disabled={!available() || loading || previous.length === 0}
                >
                  Previous
                </Button>
                <Button
                  style={rowStyle}
                  label="Next"
                  commandId="library.next"
                  disabled={!available() || loading || !page?.nextCursor}
                >
                  Next
                </Button>
              </Stack>
              <Stack direction="row" gap={1} style={rowStyle}>
                <Button label="Close" commandId="library.close" style={rowStyle}>
                  Close
                </Button>
                <Button
                  label="Select sessions"
                  commandId="library.bulk"
                  disabled={
                    !available() ||
                    loading ||
                    !page?.sessions.length ||
                    !peer?.getSessionMetadata ||
                    !peer?.updateSessionMetadata
                  }
                  style={rowStyle}
                >
                  Select sessions
                </Button>
              </Stack>
            </>
          ) : (
            <Stack direction="row" gap={compact ? 0 : 1}>
              <Button
                label="Refresh"
                commandId="library.refresh"
                disabled={!available() || loading}
                style={rowStyle}
              >
                Refresh
              </Button>
              <Button
                style={rowStyle}
                label="Previous"
                commandId="library.previous"
                disabled={!available() || loading || previous.length === 0}
              >
                Previous
              </Button>
              <Button
                style={rowStyle}
                label="Next"
                commandId="library.next"
                disabled={!available() || loading || !page?.nextCursor}
              >
                Next
              </Button>
              <Button label="Close" commandId="library.close" style={rowStyle}>
                Close
              </Button>
              <Button
                label="Select sessions"
                commandId="library.bulk"
                disabled={
                  !available() ||
                  loading ||
                  !page?.sessions.length ||
                  !peer?.getSessionMetadata ||
                  !peer?.updateSessionMetadata
                }
                style={rowStyle}
              >
                Select sessions
              </Button>
            </Stack>
          )}
          <Stack direction="column" gap={0}>
            <Text
              style={rowStyle}
              text={
                closed
                  ? "Library closed"
                  : !available()
                    ? "Recorded identities unavailable · connection or paging peer missing"
                    : loading
                      ? "Loading recorded identities"
                      : status
              }
            />
            {searchNotice ? (
              <Text
                text="Title search spans stored sessions; messages stay explicit."
                style={rowStyle}
              />
            ) : null}
          </Stack>
          {selected && available() ? (
            <Stack
              direction="column"
              gap={0}
              style={{
                layout: {
                  height: { kind: "cells", value: selectionRows + previewRows },
                  padding: 0,
                },
              }}
            >
              <Text text={selectedLine?.text ?? "Selected identity"} style={rowStyle} />
              <Stack direction="row" gap={1} style={rowStyle}>
                <Button
                  style={rowStyle}
                  label="Preview saved reply"
                  commandId="library.preview"
                  disabled={recordedReply?.kind === "pending"}
                >
                  Preview saved reply
                </Button>
                <Button
                  id={detailsId}
                  style={rowStyle}
                  label="Session details"
                  commandId="library.details"
                  disabled={!peer?.getSessionMetadata || !peer?.updateSessionMetadata}
                >
                  Session details
                </Button>
              </Stack>
              {columns < 60 ? (
                <>
                  {readButton}
                  {admissionButton}
                </>
              ) : (
                <Stack direction="row" gap={1} style={rowStyle}>
                  {readButton}
                  {admissionButton}
                </Stack>
              )}
              {recordedReply?.kind === "pending" ? (
                <Stack
                  direction="column"
                  gap={0}
                  style={{
                    layout: { height: { kind: "cells", value: previewStatusRows }, padding: 0 },
                  }}
                >
                  <Text text="Reading saved assistant reply" style={rowStyle} />
                  <Text
                    text={pendingProfile?.text ?? "Request profile: unknown"}
                    style={rowStyle}
                  />
                </Stack>
              ) : null}
              {recordedReply?.kind === "unsupported" ? (
                <Text text="Saved reply unavailable for this peer." style={rowStyle} />
              ) : null}
              {recordedReply?.kind === "invalid" ? (
                <Text text="Saved reply response invalid." style={rowStyle} />
              ) : null}
              {recordedReply?.kind === "error" ? (
                <Text text="Preview failed; select to retry." style={rowStyle} />
              ) : null}
              {recordedReply?.kind === "result" ? (
                <Stack
                  direction="column"
                  gap={0}
                  style={{ layout: { height: { kind: "cells", value: previewRows }, padding: 0 } }}
                >
                  <Text
                    style={rowStyle}
                    text={
                      previewResult?.status === "available"
                        ? "Read-only reply; not a transcript."
                        : "Saved assistant reply unavailable."
                    }
                  />
                  <Text text="Latest admission at request time." style={rowStyle} />
                  {previewResult?.status === "available" && excerptTruncated ? (
                    <Text text="Bounded excerpt; may be incomplete." style={rowStyle} />
                  ) : null}
                  <RichText
                    label="Recorded reply provenance"
                    columns={Math.max(1, columns - 2)}
                    wrap={false}
                    gap={0}
                    partStyles={{ paragraph: { style: rowStyle } }}
                    style={{
                      layout: { height: { kind: "cells", value: provenance.length }, padding: 0 },
                    }}
                    blocks={provenance.map((line) => ({
                      kind: "paragraph" as const,
                      text: line.text,
                    }))}
                  />
                  {previewResult?.status === "available" ? (
                    <RichText
                      label="Saved assistant reply excerpt"
                      columns={Math.max(1, columns - 2)}
                      wrap={false}
                      gap={0}
                      partStyles={{ paragraph: { style: rowStyle } }}
                      style={{
                        layout: {
                          height: { kind: "cells", value: excerptLines.length },
                          padding: 0,
                        },
                      }}
                      blocks={excerptLines.map((line) => ({
                        kind: "paragraph" as const,
                        runs: line.spans,
                      }))}
                    />
                  ) : null}
                </Stack>
              ) : null}
            </Stack>
          ) : null}
          {page && !loading && available() ? (
            <>
              {identityCount ? (
                <Text
                  style={rowStyle}
                  text={
                    visible().length === 0
                      ? page.sessions.length === 0
                        ? "No saved sessions match"
                        : "No saved sessions match"
                      : `${visible().length} identities on this page`
                  }
                />
              ) : null}
              <List
                id={listId}
                label="Recorded identities"
                controller={selection}
                maxVisibleItems={maxVisibleItems}
                scrollCommandId="library.scroll"
                items={visible().map(({ id, row }) => ({
                  id,
                  label: titleLabel(row),
                  commandId: "library.select",
                }))}
                style={{
                  layout: { height: { kind: "cells", value: maxVisibleItems }, padding: 0 },
                }}
                partStyles={{ item: { style: rowStyle } }}
              />
              {boundedResults ? (
                <Text
                  text="Results bounded · use Next for another page when available"
                  style={rowStyle}
                />
              ) : null}
            </>
          ) : null}
        </Stack>
      );
    },
    observe: (root) => {
      if (frame !== "main") return;
      const committed = collectSceneNodeIds(root);
      entryOrigins = frameHasSelection && committed.has(entryId) ? [entryId] : [];
      admissionEntryOrigins =
        frameHasSelection && committed.has(admissionEntryId) ? [admissionEntryId] : [];
      searchEntryOrigins =
        !disposed && !closed && context.connected && committed.has(searchEntryId)
          ? [searchEntryId]
          : [];
      filtersEntryOrigins =
        !disposed && !closed && context.connected && committed.has(filtersEntryId)
          ? [filtersEntryId]
          : [];
    },
  });
  let filterValue = filter.snapshot.value;
  const unsubscribe = filter.subscribe(() => {
    const nextValue = filter.snapshot.value;
    if (nextValue === filterValue) return;
    filterValue = nextValue;
    query = { ...query, title: nextValue };
    state.queries.set(context.connectionId, query);
    revision++;
    loading = false;
    page = undefined;
    previous = [];
    cursor = undefined;
    clearPreview();
    selected = undefined;
    status = "Title query changed · Refresh to search";
    updateRows();
  });
  const unsubscribeName = nameInput.subscribe(() => {
    if (!metadataRow) return;
    const key = nameKey(metadataRow.identity);
    const text = nameInput.snapshot.value;
    const previousDraft = state.names.get(key);
    if (!state.pending.has(key) && text === (metadataRow.metadata.title ?? ""))
      state.names.delete(key);
    else if (text !== (metadataRow.metadata.title ?? "") || previousDraft)
      state.names.set(key, { text, baseline: previousDraft?.baseline ?? metadataRow.metadata });
    source.invalidate();
  });
  function clearPreview() {
    closeAdmissions();
    entryId = allocateNodeId();
    entryOrigins = [];
    previewRevision++;
    recordedReply = undefined;
  }
  function isCurrentPreview(request: RecordedReplyRequest, requestRevision: number) {
    return (
      requestRevision === previewRevision &&
      !disposed &&
      !closed &&
      available() &&
      peer === request.peer &&
      context.connectionId === request.context.connectionId &&
      context.profileId === request.context.profileId &&
      context.generation === request.context.generation &&
      context.connected === request.context.connected &&
      selected !== undefined &&
      sameIdentity(selected, request.identity)
    );
  }
  function previewSelectedReply() {
    if (
      !available() ||
      loading ||
      bulk ||
      messages ||
      messageSearch ||
      sessionFilters ||
      admissions ||
      !selected ||
      recordedReply?.kind === "pending" ||
      !peer
    )
      return;
    const request: RecordedReplyRequest = Object.freeze({
      identity: Object.freeze({ ...selected }),
      context: Object.freeze({ ...context }),
      peer,
    });
    const requestRevision = ++previewRevision;
    recordedReply = { kind: "pending", request };
    source.invalidate();
    const preview = request.peer.previewRecordedReply;
    if (!preview) {
      recordedReply = { kind: "unsupported", request };
      source.invalidate();
      return;
    }
    void Promise.resolve()
      .then(() => {
        if (!isCurrentPreview(request, requestRevision)) return;
        return preview.call(request.peer, request.identity);
      })
      .then((value) => {
        if (!isCurrentPreview(request, requestRevision)) return;
        const parsed = parseRecordedReplyPreview(value);
        recordedReply =
          parsed && sameIdentity(parsed.identity, request.identity)
            ? { kind: "result", request, value: parsed }
            : { kind: "invalid", request };
        source.invalidate();
        return;
      })
      .catch(() => {
        if (!isCurrentPreview(request, requestRevision)) return;
        recordedReply = { kind: "error", request };
        source.invalidate();
      });
  }
  async function read(target: string | undefined, history: (string | undefined)[]) {
    const requestPeer = peer;
    if (
      !available() ||
      loading ||
      bulk ||
      messages ||
      messageSearch ||
      sessionFilters ||
      admissions ||
      !requestPeer ||
      !requestPeer.pageSessionCatalog
    )
      return;
    const request = ++revision;
    loading = true;
    clearPreview();
    selected = undefined;
    source.invalidate();
    try {
      const result = await requestPeer.pageSessionCatalog(query, target);
      if (request !== revision || !available()) return;
      page = {
        ...result,
        sessions: result.sessions.slice(0, 32),
        truncated: result.truncated || result.sessions.length > 32,
      };
      cursor = target;
      previous = history.slice(-64);
      status = "Saved-session catalogue loaded · title search is not message search";
      loading = false;
      updateRows();
    } catch {
      if (request !== revision || !available()) return;
      loading = false;
      page = undefined;
      status = "Recorded identities could not be loaded · use Refresh to retry";
      updateRows();
    }
  }
  function clear() {
    revision++;
    closeBulk();
    closeSessionFilters();
    closeMessageSearch();
    clearPreview();
    loading = false;
    page = undefined;
    previous = [];
    cursor = undefined;
    selected = undefined;
    metadataRow = undefined;
    metadataBusy = false;
    publishedMetadata = undefined;
    query = state.queries.get(context.connectionId) ?? DEFAULT_SESSION_CATALOG_QUERY;
    filter.setValue(query.title);
    status = "Use Refresh to browse saved sessions";
    updateRows();
  }
  function changeQuery(next: SessionCatalogQuery) {
    if (!available() || loading || metadataRow || bulk) return;
    query = next;
    state.queries.set(context.connectionId, query);
    page = undefined;
    previous = [];
    cursor = undefined;
    selected = undefined;
    clearPreview();
    updateRows();
    return read(undefined, []);
  }
  function navigate(action: UIActionContext | undefined, commandId: string) {
    if (!action) return;
    if (bulk) {
      void forwardBulk(commandId, action);
      return;
    }
    if (sessionFilters) {
      forwardFilters(commandId, action);
      return;
    }
    if (messageSearch) {
      forwardSearch(commandId, action);
      return;
    }
    if (admissions) {
      forwardAdmissions(commandId, action);
      return;
    }
    if (!available() || loading || messages) return;
    dispatchControllerAction(selection, action, { commandId });
    source.invalidate();
  }
  return {
    source,
    async openSelection(requested: RecordedLibrarySelection): Promise<void> {
      if (
        !available() ||
        loading ||
        metadataRow ||
        bulk ||
        messages ||
        admissions ||
        messageSearch ||
        sessionFilters
      )
        return;
      const owner = context;
      const ownerPeer = peer;
      const requestedQuery = prepareSessionCatalogQuery(requested.query);
      filter.setValue(requestedQuery.title);
      await changeQuery(requestedQuery);
      if (
        !available() ||
        peer !== ownerPeer ||
        context.connectionId !== owner.connectionId ||
        context.profileId !== owner.profileId ||
        context.generation !== owner.generation ||
        context.connected !== owner.connected ||
        query !== requestedQuery ||
        loading ||
        !page
      )
        return;
      const row = visibleRows.find((candidate) =>
        sameIdentity(candidate.identity, requested.identity),
      );
      if (!row) {
        status =
          "Selected saved session is no longer on this result page; choose a current record.";
        source.invalidate();
        return;
      }
      selected = row.identity;
      selection.setItemsAndState(
        visibleRows.map(({ id, row: entry }) => ({ id, label: titleLabel(entry) })),
        { activeId: row.id, selectedIds: [row.id] },
      );
      source.invalidate();
    },
    actions: {
      ...bulkActions,
      "library.bulk": () => {
        const requestPeer = peer;
        if (
          !available() ||
          loading ||
          !page?.sessions.length ||
          !requestPeer?.getSessionMetadata ||
          !requestPeer.updateSessionMetadata ||
          messages ||
          admissions ||
          sessionFilters ||
          messageSearch ||
          bulk
        )
          return;
        clearPreview();
        const generation = bulkGeneration;
        const instance = createBulkSessionMetadata({
          rows: page.sessions,
          peer: requestPeer,
          pending: state.pending,
          getContext: () => ({
            ...context,
            connected: available(),
            open: !closed && !disposed && generation === bulkGeneration,
          }),
          onClose: (refresh) => {
            if (bulk !== instance) return;
            closeBulk();
            if (refresh) void read(undefined, []);
          },
        });
        bulk = instance;
        unsubscribeBulk = instance.source.subscribe(() => source.invalidate());
        source.invalidate();
      },
      "library.details": () => {
        if (!available() || loading || bulk || !selected) return;
        const identity = selected;
        const row = page?.sessions.find((entry) => sameIdentity(entry.identity, identity));
        if (!row) return;
        metadataRow = row;
        metadataMissing = false;
        metadataTouched = false;
        status = state.pending.has(nameKey(row.identity))
          ? "Unconfirmed change · Read back details before another change"
          : "Session preference draft · Save name is explicit";
        loadName();
        source.invalidate();
      },
      "library.metadata.save": (action) => changeMetadata(action, "save"),
      "library.metadata.pin": (action) => changeMetadata(action, "pin"),
      "library.metadata.archive": (action) => changeMetadata(action, "archive"),
      "library.metadata.reload": (action) => readMetadata(action),
      "library.metadata.discard": (action) => {
        const target = metadataTarget(action, "discard");
        if (!target) return;
        state.names.delete(nameKey(target.row.identity));
        loadName();
        source.invalidate();
      },
      "library.metadata.rebase": (action) => {
        const target = metadataTarget(action, "rebase");
        if (!target?.draft || state.pending.has(nameKey(target.row.identity))) return;
        state.names.set(nameKey(target.row.identity), {
          text: target.draft.text,
          baseline: target.row.metadata,
        });
        status = "Name draft retained against displayed current revision; Save remains explicit";
        source.invalidate();
      },
      "library.metadata.back": async () => {
        metadataRow = undefined;
        publishedMetadata = undefined;
        metadataBusy = false;
        revision++;
        if (metadataTouched) {
          metadataTouched = false;
          await read(undefined, []);
        } else source.invalidate();
      },
      "library.query.profile": () =>
        changeQuery({ ...query, profileId: query.profileId === null ? context.profileId : null }),
      "library.query.recovery": () => {
        const choices = [null, ...SESSION_CATALOG_RECOVERIES];
        return changeQuery({
          ...query,
          recovery: choices[(choices.indexOf(query.recovery) + 1) % choices.length] ?? null,
        });
      },
      "library.query.view": () =>
        changeQuery({
          ...query,
          view: query.view === "active" ? "archived" : query.view === "archived" ? "all" : "active",
        }),
      "library.query.pinned": () => changeQuery({ ...query, pinnedOnly: !query.pinnedOnly }),
      "library.query.order": () =>
        changeQuery({ ...query, order: query.order === "recent" ? "title" : "recent" }),
      ...admissionActions,
      ...searchActions,
      ...filtersActions,
      "library.session-filters": (action: UIActionContext | undefined) => {
        if (
          bulk ||
          disposed ||
          closed ||
          !context.connected ||
          sessionFilters ||
          messageSearch ||
          messages ||
          admissions ||
          !action ||
          action.commandId !== "library.session-filters" ||
          (action.inputRoute !== "keyboard" && action.inputRoute !== "pointer") ||
          !filtersEntryOrigins.includes(action.nodeId)
        )
          return;
        const captured = { ...context };
        const capturedPeer = peer;
        const generation = filtersGeneration;
        const instance = createRecordedSessionFilters(
          () => ({
            ...captured,
            connected: context.connected,
            open:
              !disposed &&
              !closed &&
              generation === filtersGeneration &&
              peer === capturedPeer &&
              context.connectionId === captured.connectionId &&
              context.profileId === captured.profileId &&
              context.generation === captured.generation,
          }),
          capturedPeer,
          closeSessionFilters,
        );
        sessionFilters = instance;
        unsubscribeSessionFilters = instance.source.subscribe(() => source.invalidate());
        source.invalidate();
      },
      "library.message-search": (action: UIActionContext | undefined) => {
        if (
          bulk ||
          disposed ||
          closed ||
          !context.connected ||
          messageSearch ||
          sessionFilters ||
          messages ||
          admissions ||
          !action ||
          action.commandId !== "library.message-search" ||
          (action.inputRoute !== "keyboard" && action.inputRoute !== "pointer") ||
          !searchEntryOrigins.includes(action.nodeId)
        )
          return;
        const captured = { ...context };
        const capturedPeer = peer;
        const generation = searchGeneration;
        const instance = createRecordedMessageSearch(
          () => ({
            ...captured,
            connected: context.connected,
            open:
              !disposed &&
              !closed &&
              generation === searchGeneration &&
              peer === capturedPeer &&
              context.connectionId === captured.connectionId &&
              context.profileId === captured.profileId &&
              context.generation === captured.generation,
          }),
          capturedPeer,
          closeMessageSearch,
        );
        messageSearch = instance;
        unsubscribeMessageSearch = instance.source.subscribe(() => source.invalidate());
        source.invalidate();
      },
      "library.admissions": (action: UIActionContext | undefined) => {
        if (
          bulk ||
          !available() ||
          loading ||
          messages ||
          messageSearch ||
          sessionFilters ||
          admissions ||
          !selected ||
          !action ||
          action.commandId !== "library.admissions" ||
          (action.inputRoute !== "keyboard" && action.inputRoute !== "pointer") ||
          !admissionEntryOrigins.includes(action.nodeId)
        )
          return;
        const identity = { ...selected };
        admissions = createRecordedAdmissionBrowser(
          () => ({
            ...context,
            identity,
            open:
              !closed && !disposed && selected !== undefined && sameIdentity(selected, identity),
          }),
          peer,
          (chosen) => {
            if (
              !admissions ||
              messages ||
              !available() ||
              !selected ||
              !sameIdentity(selected, chosen.identity)
            )
              return;
            selectedAdmission = { ...chosen, identity: { ...chosen.identity } };
            const expected = selectedAdmission;
            messages = createRecordedMessagesViewer(
              () => ({
                ...context,
                identity: { ...expected.identity },
                submissionId: expected.submissionId,
                expectedProfileId: expected.profileId,
                expectedAdmissionSequence: expected.admissionSequence,
                open:
                  !closed &&
                  !disposed &&
                  admissions !== undefined &&
                  selectedAdmission === expected &&
                  selected !== undefined &&
                  sameIdentity(selected, expected.identity),
              }),
              peer,
              closeMessages,
            );
            unsubscribeMessages = messages.source.subscribe(() => source.invalidate());
            source.invalidate();
          },
          closeAdmissions,
        );
        unsubscribeAdmissions = admissions.source.subscribe(() => source.invalidate());
        source.invalidate();
      },
      "library.messages": (action: UIActionContext | undefined) => {
        if (
          bulk ||
          !available() ||
          loading ||
          !selected ||
          messages ||
          messageSearch ||
          sessionFilters ||
          admissions ||
          !action ||
          action.commandId !== "library.messages" ||
          (action.inputRoute !== "keyboard" && action.inputRoute !== "pointer") ||
          !entryOrigins.includes(action.nodeId)
        )
          return;
        const identity = { ...selected };
        messages = createRecordedMessagesViewer(
          () => ({
            ...context,
            identity,
            open:
              !closed && !disposed && selected !== undefined && sameIdentity(selected, identity),
          }),
          peer,
          closeMessages,
        );
        unsubscribeMessages = messages.source.subscribe(() => source.invalidate());
        source.invalidate();
      },
      "recordedMessages.load": (action: UIActionContext | undefined) =>
        forwardMessages("recordedMessages.load", action),
      "recordedMessages.next": (action: UIActionContext | undefined) =>
        forwardMessages("recordedMessages.next", action),
      "recordedMessages.previous": (action: UIActionContext | undefined) =>
        forwardMessages("recordedMessages.previous", action),
      "recordedMessages.close": (action: UIActionContext | undefined) =>
        forwardMessages("recordedMessages.close", action),
      "recordedMessages.up": (action: UIActionContext | undefined) =>
        forwardMessages("recordedMessages.up", action),
      "recordedMessages.down": (action: UIActionContext | undefined) =>
        forwardMessages("recordedMessages.down", action),
      "recordedMessages.scroll": (action: UIActionContext | undefined) =>
        forwardMessages("recordedMessages.scroll", action),
      "selection.previous": (action: UIActionContext | undefined) =>
        navigate(action, "selection.previous"),
      "selection.next": (action: UIActionContext | undefined) => navigate(action, "selection.next"),
      "selection.first": (action: UIActionContext | undefined) =>
        navigate(action, "selection.first"),
      "selection.last": (action: UIActionContext | undefined) => navigate(action, "selection.last"),
      "library.scroll": (action: UIActionContext | undefined) => {
        if (!action) return;
        const delta = action.pointer?.deltaRow ?? action.pointer?.dy ?? 0;
        if (delta !== 0) navigate(action, delta > 0 ? "selection.next" : "selection.previous");
      },
      "library.refresh": () => read(undefined, []),
      "library.next": () =>
        page?.nextCursor ? read(page.nextCursor, [...previous, cursor]) : Promise.resolve(),
      "library.previous": () =>
        previous.length
          ? read(previous[previous.length - 1], previous.slice(0, -1))
          : Promise.resolve(),
      "library.select": (action: UIActionContext | undefined) => {
        if (
          bulk ||
          !action ||
          !available() ||
          loading ||
          messages ||
          admissions ||
          messageSearch ||
          sessionFilters
        )
          return;
        const result = dispatchControllerAction(selection, action, {
          commandId: "selection.select",
        });
        if (!result.ok) return;
        clearPreview();
        selected = visible().find(({ id }) => id === result.value.snapshot.selectedId)?.identity;
        source.invalidate();
      },
      "library.preview": () => previewSelectedReply(),
      "library.close": () => {
        if (disposed || closed) return;
        closed = true;
        clear();
        onClose();
      },
    },
    updateContext(next: RecordedLibraryContext, nextPeer: RecordedSessionPeer | undefined) {
      if (disposed || closed) return;
      const changed =
        next.connectionId !== context.connectionId ||
        next.profileId !== context.profileId ||
        next.generation !== context.generation ||
        next.connected !== context.connected ||
        nextPeer !== peer;
      context = next;
      peer = nextPeer;
      if (changed) clear();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      revision++;
      closeBulk();
      closeSessionFilters();
      closeMessageSearch();
      clearPreview();
      unsubscribe();
      unsubscribeName();
      source.dispose();
      nameInput.dispose();
      filter.dispose();
      selection.dispose();
    },
  };
}
