import type { QueueConfig } from "../../config/domains/queue.ts";
import type { ControlResult } from "../../runtime/control.ts";
import type { QueueRow, QueueSource, QueueView } from "../../runtime/queue.ts";
import { CONNECTING_SESSION } from "../../runtime/pending.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/store.ts";

export const QUEUE_CONTINUE = "queue.continue";
/** Declared with its key in `actions/defaults.ts`; this feature gives it its handler. */
export const STOP_CONTINUE = "run.stopContinue";

const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template.replace(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);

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

export function titleLine(config: QueueConfig, view: QueueView): string {
  return fill(view.paused ? config.pausedTitle : config.title, { count: String(view.rows.length) });
}

export const buttonLabel = (template: string, index: number): string =>
  fill(template, { index: String(index + 1) });

/**
 * The panel shows while anything waits or the queue is held back (the way out must stay visible).
 * One message being served is a turn, not a queue.
 */
export const shown = (config: QueueConfig, view: QueueView): boolean =>
  config.enabled && (view.rows.some((row) => row.state !== "running") || view.paused);

export interface QueueUi {
  readonly expanded: boolean;
  readonly failure: string | undefined;
}

export interface QueueControl {
  readonly ui: Store<QueueUi>;
  toggle(): void;
  remove(id: string): Promise<ControlResult>;
  resume(id: string): Promise<ControlResult>;
  continue(): Promise<ControlResult>;
  stopContinue(): Promise<ControlResult>;
}

export function createQueueControl(source: QueueSource): QueueControl {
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
    resume: (id) => act(() => source.resume(id)),
    continue: () => act(() => source.continue()),
    stopContinue: () => act(() => source.stopAndContinue()),
  };
}

/**
 * The runtime's queue as the active session sees it: only its own messages, and a pause only
 * where it belongs (the session it began in, or one with messages held behind it). A new session
 * so starts with an empty, unpaused queue while the old one keeps its own with it.
 */
export function sessionQueue(
  source: QueueSource,
  client: ClientStore,
): { readonly source: QueueSource; readonly dispose: () => void } {
  let pausedIn: string | undefined;
  const derive = (): QueueView => {
    const whole = source.view.get();
    const active = client.get().activeSessionId;
    // The stand-in session shown while the runtime attaches is nobody's.
    const session = active === CONNECTING_SESSION ? undefined : active;
    // A pause belongs to the first real session seen while it holds, until it lifts.
    if (!whole.paused) pausedIn = undefined;
    else pausedIn ??= session;
    // With no session chosen yet there is nothing to scope by.
    const rows =
      session === undefined ? whole.rows : whole.rows.filter((row) => row.sessionId === session);
    const paused =
      whole.paused &&
      (session === undefined ||
        pausedIn === session ||
        rows.some((row) => row.state !== "running"));
    return { rows, paused };
  };
  const view = createStore<QueueView>(derive());
  const update = (): void => {
    const next = derive();
    const now = view.get();
    if (next.paused === now.paused && next.rows.length === now.rows.length) {
      if (next.rows.every((row, index) => Object.is(row, now.rows[index]))) return;
    }
    view.set(next);
  };
  const stops = [source.view.subscribe(update), client.subscribe(update)];
  return { source: { ...source, view }, dispose: () => stops.forEach((stop) => stop()) };
}
