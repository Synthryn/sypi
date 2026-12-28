import { useRef, useSyncExternalStore, type ReactElement } from "react";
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
import { modalsOpen } from "../ui/modals-open.ts";
import { finishedCount } from "./inline-written.ts";
import { regionProps, useRegionFocus } from "./region-focus.ts";
import { useClientSlice, useShellClient } from "./shell-client.ts";
import { cappedClass, cardClass } from "./shell-classes.ts";
import { shellKeys } from "./shell-keys.ts";
import { useDrawn } from "./sidebars.tsx";

/** What this terminal's scrollback already holds of the shown session; it outlives a remount of the app. */
interface Written {
  readonly session: string;
  readonly ids: string[];
  readonly seen: Set<string>;
}
const written = new WeakMap<ClientStore, Written>();
const NONE: readonly string[] = [];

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

/** The finished messages, written once into scrollback, and below them the ones that may still change. */
function Conversation({
  client,
  sessionId,
}: {
  readonly client: ClientStore;
  readonly sessionId: string;
}): ReactElement {
  const ids = useStore(client, (s) => selectMessageIds(s, sessionId), shallowEqualArray);
  const finished = useStore(client, (s) => finishedCount(s, sessionId));
  let ledger = written.get(client);
  if (ledger?.session !== sessionId) {
    ledger = { session: sessionId, ids: [], seen: new Set() };
    written.set(client, ledger);
  }
  // A new list (another session, or this mounted again) starts after what is already written.
  const list = useRef<{ session: string; skip: number; items: readonly string[] }>(undefined);
  if (list.current?.session !== sessionId)
    list.current = { session: sessionId, skip: ledger.ids.length, items: NONE };
  for (let at = 0; at < finished; at++) {
    const id = ids[at] as string;
    if (ledger.seen.has(id)) continue;
    ledger.seen.add(id);
    ledger.ids.push(id);
  }
  const { skip } = list.current;
  if (list.current.items.length !== ledger.ids.length - skip)
    list.current.items = ledger.ids.slice(skip);
  const { seen, ids: all } = ledger;
  const live = ids.filter((id) => !seen.has(id));
  return (
    <>
      <Scrollback key={sessionId} items={list.current.items}>
        {(id, at) => <Item key={id} client={client} id={id} previous={all[skip + at - 1]} />}
      </Scrollback>
      {/* Bottom-aligned: a reply taller than the room shows its newest rows. */}
      <div className="flex flex-col justify-end min-h-0 overflow-hidden">
        {live.map((id, at) => (
          <div key={id} className="shrink-0">
            <Item client={client} id={id} previous={at === 0 ? all.at(-1) : live[at - 1]} />
          </div>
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
        {client !== undefined && sessionId !== undefined && sessionId !== CONNECTING_SESSION && (
          <Conversation client={client} sessionId={sessionId} />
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
          <div className={covered ? "hidden" : "flex flex-col shrink-0"}>
            <div className={sheet ? "hidden" : "flex flex-col"}>
              <div className={cappedClass(1, config.layout.todoMaxRows, true, false)}>
                <Slot id="todos" />
              </div>
              <Slot id="intent" />
              <Slot id="stop" />
              <Slot id="session.pills" />
              <Slot id="session.dock" />
            </div>
            <div className={sheet ? "flex flex-col flex-1 min-h-0" : "flex flex-col"}>
              <Slot id="plugin.views" />
            </div>
            <div className={cardClass(config.ask.minRows, config.ask.maxRows, rows)}>
              <Slot id="ask" />
            </div>
            <div
              ref={regionRef("approvals")}
              className={cardClass(config.layout.dockMinRows, config.layout.dockMaxRows, rows)}
            >
              <Slot id="approval" />
            </div>
            <div
              ref={regionRef("statusline")}
              className={sheet || paged ? "hidden" : "flex flex-col"}
            >
              <Slot id="statusline" />
            </div>
            <div {...regionProps("composer")} className={sheet ? "hidden" : "flex flex-col"}>
              <Slot id="composer" />
            </div>
          </div>
          <Slot id="panes" props={{ reservedColumns: 0 }} />
          <Slot id="launch" />
        </>
      )}
      <Slot id="palette" />
      <Slot id="toasts" />
      <Slot id="approval.sheet" />
    </div>
  );
}
