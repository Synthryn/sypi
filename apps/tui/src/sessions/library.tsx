/** @jsxImportSource @sytui/react */
import { Button, Input, List, RichText, Stack, Text } from "@sytui/react";
import { renderReactLayout } from "../presentation/react-compat.ts";
import { createAppSource, createControllerSource, type UIActionContext } from "sytui";
import {
  ListController,
  TextInputController,
  createRichTextModel,
  dispatchControllerAction,
  wrapRichTextLines,
} from "sytui/ui";
import type {
  RemoteProfilePeer,
  RemoteRecordedSessionPage,
} from "../../../../packages/client/src/remote-profile-peer.ts";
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

type RecordedSessionPeer = Pick<
  RemoteProfilePeer,
  | "pageRecordedSessions"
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
  const lines = wrapRichTextLines(createRichTextModel([{ text }]), Math.max(1, columns - 1));
  const truncated = lines.length > 1;
  return {
    text: `${lines[0]?.text ?? ""}${truncated ? "…" : ""}`,
    truncated,
  };
}
const rowStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };

/** Private read-only view; the caller supplies live connection identity updates. */
export function createRecordedSessionLibrary(
  initialContext: RecordedLibraryContext,
  initialPeer: RecordedSessionPeer | undefined,
  onClose: () => void,
) {
  const listId = allocateNodeId();
  let context = initialContext;
  let peer = initialPeer;
  let disposed = false;
  let closed = false;
  let revision = 0;
  let previewRevision = 0;
  let loading = false;
  let status = "Use Refresh to browse recorded identities";
  let page: RemoteRecordedSessionPage | undefined;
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
  function closeSessionFilters() {
    filtersGeneration++;
    unsubscribeSessionFilters?.();
    unsubscribeSessionFilters = undefined;
    const instance = sessionFilters;
    sessionFilters = undefined;
    filtersEntryId = allocateNodeId();
    filtersEntryOrigins = [];
    instance?.dispose();
    if (!disposed) appSource.invalidate();
  }
  function forwardFilters(command: string, action: UIActionContext) {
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
    if (!disposed) appSource.invalidate();
  }
  function forwardSearch(command: string, action: UIActionContext) {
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
    if (!disposed) appSource.invalidate();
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
    if (!disposed) appSource.invalidate();
  }
  function forwardMessages(
    command: keyof ReturnType<typeof createRecordedMessagesViewer>["actions"],
    action: UIActionContext,
  ) {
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
  function forwardAdmissions(command: string, action: UIActionContext) {
    if (!admissions || messages || messageSearch || sessionFilters || disposed || closed) return;
    admissions.actions[command]?.(action);
  }
  // Register the bounded row commands before any child render or host action-map copy.
  const admissionActions: Record<string, (action: UIActionContext) => void> = {};
  const filtersActions: Record<string, (action: UIActionContext) => void> = {};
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
  const searchActions: Record<string, (action: UIActionContext) => void> = {};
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
  const filter = new TextInputController({ maxLength: 256 });
  const selection = new ListController({
    items: [],
    activeId: null,
    selectedId: null,
    controlled: true,
  });
  const available = () =>
    !disposed && !closed && context.connected && Boolean(peer?.pageRecordedSessions);
  const visible = () =>
    (page?.sessions.slice(0, 64) ?? [])
      .map((identity, index) => ({ id: `recorded-${index}`, identity }))
      .filter(({ identity }) =>
        label(identity).toLowerCase().includes(filter.snapshot.value.toLowerCase()),
      );
  function updateRows() {
    selection.setItemsAndState(
      visible().map(({ id, identity }) => ({ id, label: rowLabel(identity) })),
      { activeId: null, selectedIds: [] },
    );
    appSource.invalidate();
  }
  const appSource = createAppSource({
    initialState: null,
    render: (_state, renderContext) => {
      if (sessionFilters) {
        return sessionFilters.source.render(sessionFilters.source.getSnapshot(), renderContext);
      }
      if (messageSearch) {
        return messageSearch.source.render(messageSearch.source.getSnapshot(), renderContext);
      }
      if (messages) return messages.source.render(messages.source.getSnapshot(), renderContext);
      if (admissions)
        return admissions.source.render(admissions.source.getSnapshot(), renderContext);
      const columns = renderContext?.viewport.columns ?? 80;
      const rows = renderContext?.viewport.rows ?? 24;
      const compact = columns < 80 || rows <= 24;
      const toolbarRows = columns < 60 ? 4 : 1;
      const hasList = Boolean(page && !loading && available());
      const hasSelection = Boolean(selected && available());
      const searchNotice = hasList && !recordedReply;
      const boundedResults = hasList && (page?.truncated || (page?.sessions.length ?? 0) > 64);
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
        2 + // heading and read-only notice
        1 + // filter
        toolbarRows +
        1 + // paging status
        Number(searchNotice) +
        (hasSelection ? 3 + previewStatusRows + provenance.length : 0) +
        Number(hasList) + // identity count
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
        Math.min(64, rows - fixedRows - excerptLines.length - Number(excerptTruncated)),
      );
      if (rows < 10) {
        entryOrigins = [];
        admissionEntryOrigins = [];
        searchEntryOrigins = [];
        filtersEntryOrigins = [];
        return renderReactLayout(
          <Stack direction="column" gap={0} className="grow min-h-0">
            <Text text="Recorded session identities" className="bold" style={rowStyle} />
            <Text
              text="Resize to 60×18 to browse; page, filter and selection are kept."
              style={rowStyle}
            />
            <Button label="Close" commandId="library.close" style={rowStyle}>
              Close
            </Button>
          </Stack>,
          {},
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
      const root = renderReactLayout(
        <Stack direction="column" gap={0} className="grow min-h-0">
          <Stack direction="row" gap={1} style={rowStyle}>
            <Text
              text={columns < 60 ? "Library" : "Recorded session identities"}
              className="bold"
              style={rowStyle}
            />
            {searchButton}
            {filtersButton}
          </Stack>
          <Text text="Read-only metadata. No attach, resume or replay." style={rowStyle} />
          <Input
            style={rowStyle}
            controller={filter}
            label="Filter identities on this page"
            disabled={!available() || loading}
          />
          <Stack direction={columns < 60 ? "column" : "row"} gap={compact ? 0 : 1}>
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
          </Stack>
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
              <Text text="Page filter is not title or message search" style={rowStyle} />
            ) : null}
          </Stack>
          {selected && available() ? (
            <Stack
              direction="column"
              gap={0}
              style={{ layout: { height: { kind: "cells", value: 3 + previewRows }, padding: 0 } }}
            >
              <Text text={selectedLine?.text ?? "Selected identity"} style={rowStyle} />
              <Button
                style={rowStyle}
                label="Preview saved reply"
                commandId="library.preview"
                disabled={recordedReply?.kind === "pending"}
              >
                Preview saved reply
              </Button>
              <Stack direction="row" gap={1} style={rowStyle}>
                {readButton}
                {admissionButton}
              </Stack>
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
              <Text
                style={rowStyle}
                text={
                  visible().length === 0
                    ? page.sessions.length === 0
                      ? "No recorded identities"
                      : "No identities match on this page"
                    : `${visible().length} identities on this page`
                }
              />
              <List
                id={listId}
                label="Recorded identities"
                controller={selection}
                maxVisibleItems={maxVisibleItems}
                scrollCommandId="library.scroll"
                focusAllItems
                items={visible().map(({ id, identity }) => ({
                  id,
                  label: rowLabel(identity),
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
        </Stack>,
        {},
      );
      const committed = collectSceneNodeIds(root);
      entryOrigins = hasSelection && committed.has(entryId) ? [entryId] : [];
      admissionEntryOrigins =
        hasSelection && committed.has(admissionEntryId) ? [admissionEntryId] : [];
      searchEntryOrigins =
        !disposed && !closed && context.connected && committed.has(searchEntryId)
          ? [searchEntryId]
          : [];
      filtersEntryOrigins =
        !disposed && !closed && context.connected && committed.has(filtersEntryId)
          ? [filtersEntryId]
          : [];
      return root;
    },
  });
  const source = createControllerSource({ controllers: { filter, selection }, source: appSource });
  let filterValue = filter.snapshot.value;
  const unsubscribe = filter.subscribe(() => {
    const nextValue = filter.snapshot.value;
    if (nextValue === filterValue) return;
    filterValue = nextValue;
    clearPreview();
    selected = undefined;
    updateRows();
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
    appSource.invalidate();
    const preview = request.peer.previewRecordedReply;
    if (!preview) {
      recordedReply = { kind: "unsupported", request };
      appSource.invalidate();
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
        appSource.invalidate();
        return;
      })
      .catch(() => {
        if (!isCurrentPreview(request, requestRevision)) return;
        recordedReply = { kind: "error", request };
        appSource.invalidate();
      });
  }
  async function read(target: string | undefined, history: (string | undefined)[]) {
    const requestPeer = peer;
    if (
      !available() ||
      loading ||
      messages ||
      messageSearch ||
      sessionFilters ||
      admissions ||
      !requestPeer ||
      !requestPeer.pageRecordedSessions
    )
      return;
    const request = ++revision;
    loading = true;
    clearPreview();
    selected = undefined;
    appSource.invalidate();
    try {
      const result = await requestPeer.pageRecordedSessions(target);
      if (request !== revision || !available()) return;
      page = {
        ...result,
        sessions: result.sessions.slice(0, 64),
        truncated: result.truncated || result.sessions.length > 64,
      };
      cursor = target;
      previous = history.slice(-64);
      status = "Identity filter applies only to this page";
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
    closeSessionFilters();
    closeMessageSearch();
    clearPreview();
    loading = false;
    page = undefined;
    previous = [];
    cursor = undefined;
    selected = undefined;
    filter.setValue("");
    status = "Use Refresh to browse recorded identities";
    updateRows();
  }
  function navigate(action: UIActionContext, commandId: string) {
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
    appSource.invalidate();
  }
  return {
    source,
    actions: {
      ...admissionActions,
      ...searchActions,
      ...filtersActions,
      "library.session-filters": (action: UIActionContext) => {
        if (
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
        unsubscribeSessionFilters = instance.source.subscribe(() => appSource.invalidate());
        appSource.invalidate();
      },
      "library.message-search": (action: UIActionContext) => {
        if (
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
        unsubscribeMessageSearch = instance.source.subscribe(() => appSource.invalidate());
        appSource.invalidate();
      },
      "library.admissions": (action: UIActionContext) => {
        if (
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
            unsubscribeMessages = messages.source.subscribe(() => appSource.invalidate());
            appSource.invalidate();
          },
          closeAdmissions,
        );
        unsubscribeAdmissions = admissions.source.subscribe(() => appSource.invalidate());
        appSource.invalidate();
      },
      "library.messages": (action: UIActionContext) => {
        if (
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
        unsubscribeMessages = messages.source.subscribe(() => appSource.invalidate());
        appSource.invalidate();
      },
      "recordedMessages.load": (action: UIActionContext) =>
        forwardMessages("recordedMessages.load", action),
      "recordedMessages.next": (action: UIActionContext) =>
        forwardMessages("recordedMessages.next", action),
      "recordedMessages.previous": (action: UIActionContext) =>
        forwardMessages("recordedMessages.previous", action),
      "recordedMessages.close": (action: UIActionContext) =>
        forwardMessages("recordedMessages.close", action),
      "recordedMessages.up": (action: UIActionContext) =>
        forwardMessages("recordedMessages.up", action),
      "recordedMessages.down": (action: UIActionContext) =>
        forwardMessages("recordedMessages.down", action),
      "recordedMessages.scroll": (action: UIActionContext) =>
        forwardMessages("recordedMessages.scroll", action),
      "selection.previous": (action: UIActionContext) => navigate(action, "selection.previous"),
      "selection.next": (action: UIActionContext) => navigate(action, "selection.next"),
      "selection.first": (action: UIActionContext) => navigate(action, "selection.first"),
      "selection.last": (action: UIActionContext) => navigate(action, "selection.last"),
      "library.scroll": (action: UIActionContext) => {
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
      "library.select": (action: UIActionContext) => {
        if (!available() || loading || messages || admissions || messageSearch || sessionFilters)
          return;
        const result = dispatchControllerAction(selection, action, {
          commandId: "selection.select",
        });
        if (!result.ok) return;
        clearPreview();
        selected = visible().find(({ id }) => id === result.value.snapshot.selectedId)?.identity;
        appSource.invalidate();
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
      closeSessionFilters();
      closeMessageSearch();
      clearPreview();
      unsubscribe();
      source.dispose();
      filter.dispose();
      selection.dispose();
    },
  };
}
