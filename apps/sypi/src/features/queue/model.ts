import type { QueueConfig } from "../../config/domains/queue.ts";
import type { ControlResult } from "../../runtime/control.ts";
import type { QueueRow, QueueSource } from "../../runtime/queue.ts";
import { CONNECTING_SESSION } from "../../runtime/pending.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

export const QUEUE_CONTINUE = "queue.continue";
/** Declared with its key in `actions/defaults.ts`; this feature gives it its handler. */
export const STOP_CONTINUE = "run.stopContinue";

/** One line of text, cut to `max` characters with an ellipsis. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 1))}\u2026`;
}

export const stateLabel = (config: QueueConfig, row: QueueRow, paused: boolean): string =>
  config.states[row.state === "queued" && paused ? "paused" : row.state];

/** `config.row` filled in for the row at 0-based `index`. */
export function rowLine(
  config: QueueConfig,
  row: QueueRow,
  index: number,
  paused: boolean,
): string {
  return fill(config.row, {
    index: String(index + 1),
    state: stateLabel(config, row, paused),
    profile: row.profile,
    text: oneLine(row.text, config.textMaxChars),
  });
}

export function titleLine(config: QueueConfig, view: SessionQueueView): string {
  const waits = view.elsewhere && view.rows.some((row) => row.state === "queued");
  const running = waits ? config.elsewhereTitle : config.title;
  const title = fill(view.paused ? config.pausedTitle : running, {
    count: String(view.rows.length),
  });
  return view.rows.length === 1 ? title.replace(/\bitems\b/u, "item") : title;
}

/** A button's label; the place only tells rows apart, so a lone row's button says just the verb. */
export const buttonLabel = (template: string, index: number, count: number): string =>
  fill(template, { index: count === 1 ? "" : String(index + 1) }).trim();

/**
 * The panel shows while a message waits behind another or is held back by a pause. A pause with
 * nothing queued (a plain stop) shows nothing: the next message would run anyway, and a message that
 * a blocked pause holds brings the panel and its Resume back. A lone message about to be served is
 * a turn, not a queue: it must not flash "queued".
 */
export const shown = (config: QueueConfig, view: SessionQueueView): boolean =>
  config.enabled &&
  view.rows.length > 0 &&
  (view.paused ||
    view.rows.some(
      (row, index) =>
        row.state === "suspended" || (row.state === "queued" && (index > 0 || view.busy)),
    ));

interface QueueUi {
  readonly expanded: boolean;
  readonly failure: string | undefined;
}

export interface QueueControl {
  readonly ui: Store<QueueUi>;
  toggle(): void;
  remove(id: string): Promise<ControlResult>;
  /** Withdraws a waiting message and puts its text in front of what is in the composer. */
  edit(row: QueueRow): Promise<ControlResult>;
  /** Where `edit` puts the text; set when the feature installs. */
  bind(client: ClientStore): void;
  resume(id: string): Promise<ControlResult>;
  continue(session: string | undefined): Promise<ControlResult>;
  stopContinue(): Promise<ControlResult>;
}

export function createQueueControl(source: QueueSource): QueueControl {
  let client: ClientStore | undefined;
  const ui = createStore<QueueUi>({ expanded: false, failure: undefined });
  const act = async (run: () => Promise<ControlResult>): Promise<ControlResult> => {
    const result = await run();
    ui.set((state) => ({ ...state, failure: result.ok ? undefined : result.reason }));
    return result;
  };
  return {
    ui,
    toggle: () => ui.set((state) => ({ ...state, expanded: !state.expanded })),
    remove: (id) => act(() => source.remove(id)),
    bind: (store) => {
      client = store;
    },
    edit: (row) =>
      act(async () => {
        const result = await source.remove(row.id);
        if (result.ok && client !== undefined) {
          // Only after the runtime confirms the withdrawal: a refused one must not duplicate the message.
          const draft = client.get().ui[row.sessionId]?.draft ?? "";
          client.setDraft(row.sessionId, draft === "" ? row.text : `${row.text}\n${draft}`);
        }
        return result;
      }),
    resume: (id) => act(() => source.resume(id)),
    continue: (session) => act(() => source.continue(session)),
    stopContinue: () => act(() => source.stopAndContinue()),
  };
}

/** The queue as the active session sees it: its own messages, and whether its own queue is held. */
export interface SessionQueueView {
  readonly rows: readonly QueueRow[];
  readonly paused: boolean;
  /** A message is being served somewhere (maybe another session): a queued message here waits for it. */
  readonly busy: boolean;
  /** What is served is in another window or folder, so none of this window's rows shows it. */
  readonly elsewhere: boolean;
  /** Undefined before a real session is chosen; then everything shows and Resume releases all. */
  readonly session: string | undefined;
}

export function sessionQueue(
  source: QueueSource,
  client: ClientStore,
): { readonly view: Store<SessionQueueView>; readonly dispose: () => void } {
  const derive = (): SessionQueueView => {
    const whole = source.view.get();
    const active = client.get().activeSessionId;
    // The stand-in session shown while the runtime attaches is nobody's.
    const session = active === CONNECTING_SESSION ? undefined : active;
    return {
      rows:
        session === undefined ? whole.rows : whole.rows.filter((row) => row.sessionId === session),
      paused:
        session === undefined
          ? whole.pausedSessions.length > 0
          : whole.pausedSessions.includes(session),
      busy: whole.busyElsewhere === true || whole.rows.some((row) => row.state === "running"),
      elsewhere: whole.busyElsewhere === true,
      session,
    };
  };
  const view = createStore<SessionQueueView>(derive());
  const update = (): void => {
    const next = derive();
    const now = view.get();
    if (
      next.paused === now.paused &&
      next.busy === now.busy &&
      next.elsewhere === now.elsewhere &&
      next.session === now.session &&
      next.rows.length === now.rows.length &&
      next.rows.every((row, index) => Object.is(row, now.rows[index]))
    )
      return;
    view.set(next);
  };
  const stops = [source.view.subscribe(update), client.subscribe(update)];
  return { view, dispose: () => stops.forEach((stop) => stop()) };
}
