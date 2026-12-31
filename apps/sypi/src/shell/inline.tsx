import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { Scrollback, useRenderContext } from "@synthryn/sytui";
import { MessageItem } from "../features/transcript/message.tsx";
import { regionRef } from "../features/tour/regions.ts";
import { CONNECTING_SESSION } from "../runtime/pending.ts";
import { Slot, useSlots, useUiMode } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import type { ClientStore } from "../state/client-store.ts";
import { selectMessage, selectMessageIds, shallowEqualArray } from "../state/selectors.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { Column } from "../ui/column.tsx";
import { ShelfProvider, type Shelf } from "../ui/loaded.ts";
import { modalsOpen } from "../ui/modals-open.ts";
import { PrintedRows } from "./graphics.tsx";
import {
  finishedCount,
  withFinished,
  writtenStore,
  type Entry,
  type Mark,
} from "./inline-written.ts";
import { regionProps, useRegionFocus } from "./region-focus.ts";
import { useClientSlice, useShellClient } from "./shell-client.ts";
import { cappedClass } from "./shell-classes.ts";
import { shellKeys } from "./shell-keys.ts";
import { freeRows, useMainArea } from "./main-area.ts";
import { WaitingCards } from "./waiting-cards.tsx";
import { useDrawn } from "./sidebars.tsx";

function Item({
  client,
  id,
  previous,
}: {
  readonly client: ClientStore;
  readonly id: string;
  readonly previous: string | undefined;
}): ReactElement {
  const continued = useStore(
    client,
    (s) =>
      previous !== undefined &&
      selectMessage(s, id)?.role === "assistant" &&
      selectMessage(s, previous)?.role === "assistant",
  );
  return <MessageItem client={client} messageId={id} group={Object.assign([id], { continued })} />;
}

type ItemProps = Parameters<typeof Item>[0];

/** What each message has loaded, from its first frame in the footer until it is printed. */
type Shelves = Map<string, Shelf>;

/** A message in the footer. One that arrives finished is mounted unseen, to load what it shows. */
function Live({
  shelves,
  finished,
  onLoaded,
  ...item
}: ItemProps & {
  readonly shelves: Shelves;
  readonly finished: boolean;
  readonly onLoaded: () => void;
}): ReactElement {
  const { id } = item;
  const [shelf] = useState<Shelf>(() => ({ values: new Map(), pending: 0, done: onLoaded }));
  const [unseen] = useState(finished);
  useLayoutEffect(() => {
    shelves.set(id, shelf);
  }, [shelves, id, shelf]);
  return (
    <div className={unseen ? "hidden" : "shrink-0"}>
      <ShelfProvider value={shelf}>
        <Item {...item} />
      </ShelfProvider>
    </div>
  );
}

/** A message in the scrollback, painted once: with all it had loaded in the footer. */
function Final({ shelves, ...item }: ItemProps & { readonly shelves: Shelves }): ReactElement {
  const { id } = item;
  const [shelf] = useState(() => shelves.get(id));
  useLayoutEffect(() => () => void shelves.delete(id), [shelves, id]);
  return (
    <PrintedRows>
      <ShelfProvider value={shelf}>
        <Item {...item} />
      </ShelfProvider>
    </PrintedRows>
  );
}

/** The published SyTUI's `<Scrollback>` has no `mark`, and ignores one spread into it. */
const MARKS: { readonly mark?: (entry: Entry) => Mark | undefined } = {
  mark: (entry) => (entry.kind === "session" ? undefined : entry.mark),
};

/** The finished messages, written once into scrollback, and below them the ones that may still change. */
function Conversation({
  client,
  sessionId,
}: {
  readonly client: ClientStore;
  /** Undefined while no session is shown; what is still being written stays mounted. */
  readonly sessionId: string | undefined;
}): ReactElement {
  const shown = sessionId ?? "";
  const ids = useStore(client, (s) => selectMessageIds(s, shown), shallowEqualArray);
  const finished = useStore(client, (s) => finishedCount(s, shown));
  const run = useStore(client, (s) => {
    const last = s.entities.sessions[shown]?.runIds.at(-1);
    return s.entities.runs[last ?? ""]?.status;
  });
  const unread = useStore(client, (s) => s.unread);
  const ledger = writtenStore(client);
  const written = useStore(ledger, (state) => state);
  const [shelves] = useState<Shelves>(() => new Map());
  const [loads, setLoads] = useState(0);
  const [onLoaded] = useState(() => () => setLoads((count) => count + 1));
  // After the commit: a render that is thrown away must not count as written.
  useLayoutEffect(() => {
    const ready = (id: string): boolean => shelves.get(id)?.pending === 0;
    ledger.set((now) => withFinished(now, client.get(), shown, ready));
  }, [ledger, client, shown, ids, finished, run, unread, shelves, loads]);
  // Mounted again, it starts after what is already in scrollback.
  const [skip] = useState(() => ledger.get().entries.length);
  const items = useMemo(() => written.entries.slice(skip), [written.entries, skip]);
  const live = ids.filter((id) => !written.seen.has(id));
  const open = new Set(ids.slice(finished));
  const last = written.session === sessionId ? written.entries.at(-1) : undefined;
  const above = last?.kind === "message" ? last.id : undefined;
  return (
    <>
      <Scrollback items={items} {...MARKS}>
        {(entry, at) =>
          entry.kind === "message" ? (
            <Final
              key={at}
              shelves={shelves}
              client={client}
              id={entry.id}
              previous={entry.previous}
            />
          ) : entry.kind === "session" ? (
            <div key={at} className="pt-1 text-subtle truncate">
              {`-- ${entry.title} --`}
            </div>
          ) : (
            <div key={at} className="h-1" />
          )
        }
      </Scrollback>
      {/* Bottom-aligned: a reply taller than the room shows its newest rows. */}
      <div className="flex flex-col justify-end min-h-0 overflow-hidden">
        {live.map((id, at) => (
          <Live
            key={id}
            shelves={shelves}
            finished={!open.has(id)}
            onLoaded={onLoaded}
            client={client}
            id={id}
            previous={at === 0 ? above : live[at - 1]}
          />
        ))}
      </div>
    </>
  );
}

/**
 * The inline presentation: SyPi runs under the shell prompt. Finished conversation goes into the
 * terminal's own scrollback; only a footer (the reply still arriving, approvals, the message box and
 * the status line) is drawn. A sheet or full-page view grows the footer to the whole terminal.
 */
export function InlineShell({ app }: { readonly app: AppStore }): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const { rows } = useRenderContext().viewport;
  useRegionFocus(() => {
    if (actions.get("composer.focus") === undefined) return false;
    void actions.run("composer.focus");
    return true;
  });
  const client = useShellClient(app);
  const sessionId = useClientSlice(client, (s) => s.activeSessionId, undefined);
  const covered = useStore(app, (state) => state.paneFullscreen === true);
  const main = useMainArea(covered, true);
  const [paneRows, setPaneRows] = useState(0);
  useEffect(() => freeRows.set(rows - paneRows), [rows, paneRows]);
  const panelOpen = useStore(app, (state) => state.panelOpen === true);
  const sheet = useStore(app, (state) => state.panelOpen === true && state.panelFocused === true);
  const modal = useStore(modalsOpen, (count) => count > 0);
  const takenOver = useDrawn("takeover");
  const slots = useSlots();
  const mode = useUiMode();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("transcript"),
  );
  const paged = slots.resolve("transcript", mode).some((item) => item.kind === "replace");
  const whole = takenOver || paged || covered || sheet || modal;
  const page = takenOver || paged || covered || sheet;
  return (
    <div
      {...shellKeys(actions, panelOpen && !covered)}
      className={`relative flex flex-col w-full text-ink ${theme.typography.body}`}
      style={{
        glyphProfile: config.appearance.ascii ? "ascii" : "unicode",
        ...(whole ? { height: `${rows}rem` } : { maxHeight: `${rows}rem` }),
      }}
    >
      {/* Stays mounted under a page, so scrollback is never written again. */}
      <div className={page ? "hidden" : "flex flex-col min-h-0"}>
        {client !== undefined && (
          <Conversation
            client={client}
            sessionId={sessionId === CONNECTING_SESSION ? undefined : sessionId}
          />
        )}
      </div>
      {takenOver ? (
        <Slot id="takeover" />
      ) : (
        <>
          {paged && !covered && !sheet && (
            <div {...regionProps("transcript")} className="flex flex-col flex-1 min-h-0">
              <Slot id="transcript" />
            </div>
          )}
          <div {...main} className={covered ? "hidden" : "flex flex-col min-h-0"}>
            <div className={sheet ? "hidden" : "flex flex-col min-h-0"}>
              <Column className="min-h-0">
                <div className={cappedClass(1, config.layout.todoMaxRows)}>
                  <Slot id="todos" />
                </div>
              </Column>
              <Slot id="intent" />
              <Slot id="stop" />
              <Column className="min-h-0">
                <Slot id="session.pills" />
                <Slot id="session.dock" />
              </Column>
            </div>
            <div className={sheet ? "flex flex-col flex-1 min-h-0" : "flex flex-col"}>
              <Slot id="plugin.views" />
            </div>
            <WaitingCards />
            {/* Not in a `Column`: the minimal bar fits itself to the whole width. */}
            <div
              ref={regionRef("statusline")}
              className={sheet || paged ? "hidden" : "flex flex-col shrink-0"}
            >
              <Slot id="statusline" />
            </div>
            <div
              {...regionProps("composer")}
              className={sheet ? "hidden" : "flex flex-col shrink-0"}
            >
              <Slot id="composer" />
            </div>
          </div>
          <div
            className={`flex flex-col ${covered ? "flex-1 min-h-0" : "shrink-0"}`}
            onLayoutChange={(event) => setPaneRows(event.rect.height)}
          >
            <Slot id="panes" props={{ reservedColumns: 0 }} />
          </div>
          <Slot id="launch" />
        </>
      )}
      <Slot id="palette" />
      <Slot id="toasts" />
    </div>
  );
}
