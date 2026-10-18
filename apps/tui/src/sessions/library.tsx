/** @jsxImportSource sytui */
import { createAppSource, createControllerSource, type UIActionContext } from "sytui";
import {
  Button,
  Input,
  List,
  ListController,
  Stack,
  Text,
  TextInputController,
  dispatchControllerAction,
} from "sytui/ui";
import type {
  RemoteProfilePeer,
  RemoteRecordedSessionPage,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import { allocateNodeId } from "../presentation/node-id.ts";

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

/** Private read-only view; the caller supplies live connection identity updates. */
export function createRecordedSessionLibrary(
  initialContext: RecordedLibraryContext,
  initialPeer: Pick<RemoteProfilePeer, "pageRecordedSessions"> | undefined,
  onClose: () => void,
) {
  const listId = allocateNodeId();
  let context = initialContext;
  let peer = initialPeer;
  let disposed = false;
  let closed = false;
  let revision = 0;
  let loading = false;
  let status = "Use Refresh to browse recorded identities";
  let page: RemoteRecordedSessionPage | undefined;
  let cursor: string | undefined;
  let previous: (string | undefined)[] = [];
  let selected: EventHistoryIdentity | undefined;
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
      const columns = renderContext?.viewport.columns ?? 80;
      const rows = renderContext?.viewport.rows ?? 24;
      const compact = columns < 80 || rows < 24;
      if (rows < 10) {
        return (
          <Stack direction="column" gap={0} className="grow min-h-0">
            <Text text="Recorded session identities" className="bold" />
            <Text text="Resize to 60×18 to browse; page, filter and selection are kept." />
            <Button label="Close" commandId="library.close">
              Close
            </Button>
          </Stack>
        );
      }
      return (
        <Stack direction="column" gap={0} className="grow min-h-0">
          <Text text="Recorded session identities" className="bold" />
          <Text text="Read-only metadata. No attach, resume or replay." />
          <Input
            controller={filter}
            label="Filter identities on this page"
            disabled={!available() || loading}
          />
          <Stack direction={columns < 60 ? "column" : "row"} gap={compact ? 0 : 1}>
            <Button label="Refresh" commandId="library.refresh" disabled={!available() || loading}>
              Refresh
            </Button>
            <Button
              label="Previous"
              commandId="library.previous"
              disabled={!available() || loading || previous.length === 0}
            >
              Previous
            </Button>
            <Button
              label="Next"
              commandId="library.next"
              disabled={!available() || loading || !page?.nextCursor}
            >
              Next
            </Button>
            <Button label="Close" commandId="library.close">
              Close
            </Button>
          </Stack>
          <Stack direction="column" gap={0}>
            <Text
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
            {page && !loading && available() ? <Text text="not title or message search" /> : null}
          </Stack>
          {selected && available() ? (
            <Text text={`Selected identity: ${label(selected)} · metadata only`} />
          ) : null}
          {page && !loading && available() ? (
            <>
              <Text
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
                maxVisibleItems={Math.max(1, Math.min(64, rows - (compact ? 17 : 16)))}
                scrollCommandId="library.scroll"
                focusAllItems
                items={visible().map(({ id, identity }) => ({
                  id,
                  label: rowLabel(identity),
                  commandId: "library.select",
                }))}
                className="grow min-h-0"
              />
              {page.truncated || page.sessions.length > 64 ? (
                <Text text="Results bounded · use Next for another page when available" />
              ) : null}
            </>
          ) : null}
        </Stack>
      );
    },
  });
  const source = createControllerSource({ controllers: { filter, selection }, source: appSource });
  let filterValue = filter.snapshot.value;
  const unsubscribe = filter.subscribe(() => {
    const nextValue = filter.snapshot.value;
    if (nextValue === filterValue) return;
    filterValue = nextValue;
    updateRows();
  });
  async function read(target: string | undefined, history: (string | undefined)[]) {
    const requestPeer = peer;
    if (!available() || loading || !requestPeer || !requestPeer.pageRecordedSessions) return;
    const request = ++revision;
    loading = true;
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
    if (!available() || loading) return;
    dispatchControllerAction(selection, action, { commandId });
    appSource.invalidate();
  }
  return {
    source,
    actions: {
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
        if (!available() || loading) return;
        const result = dispatchControllerAction(selection, action, {
          commandId: "selection.select",
        });
        if (!result.ok) return;
        selected = visible().find(({ id }) => id === result.value.snapshot.selectedId)?.identity;
        appSource.invalidate();
      },
      "library.close": () => {
        if (disposed || closed) return;
        closed = true;
        clear();
        onClose();
      },
    },
    updateContext(
      next: RecordedLibraryContext,
      nextPeer: Pick<RemoteProfilePeer, "pageRecordedSessions"> | undefined,
    ) {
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
      unsubscribe();
      source.dispose();
      filter.dispose();
      selection.dispose();
    },
  };
}
