import { ToastQueue } from "@synthryn/sytui";
import type { ToastsConfig } from "../../config/domains/toasts.ts";
import type { AppStore } from "../../state/app-state.ts";
import { modalsOpen } from "../../ui/modals-open.ts";

export type ToastTone = "info" | "success" | "warning" | "danger";

/** Where a notification came from; the notification center groups and filters by it. */
export type ToastSource = "run" | "approval" | "job" | "plugin" | "system" | "subscription";

/** A button on a toast: pressing it runs the action, then the toast closes. */
export interface ToastButton {
  readonly label: string;
  readonly actionId: string;
  readonly argument?: string;
}

/** One notification: what it says, how it looks, and what a click on it does. */
export interface ToastRequest {
  readonly tone?: ToastTone;
  readonly text: string;
  readonly title?: string;
  /** Run when the toast is clicked, then the toast closes. */
  readonly actionId?: string;
  readonly argument?: string;
  /** Overrides the settings' duration; 0 keeps the toast until it is dismissed. */
  readonly durationMs?: number;
  /** Extra buttons under the text (a package can ask for them); the notification center keeps them. */
  readonly buttons?: readonly ToastButton[];
  /** Defaults to `system`. */
  readonly source?: ToastSource;
  /** The package that asked for it, when `source` is `plugin`. */
  readonly from?: string;
}

export interface ToastHub {
  readonly queue: ToastQueue<ToastRequest>;
  /** The window is narrow: the stack keeps `maxNarrow` toasts instead of `max`. */
  narrow: boolean;
  show(request: ToastRequest): void;
  /** What focuses each toast on screen, by its queue key; the drawn toasts fill it. */
  readonly focusers: Map<string, () => void>;
  /** Moves focus to the newest toast on screen; nothing happens without one. */
  focusNewest(): void;
}

const hubs = new WeakMap<AppStore, ToastHub>();

/** What a gate decides about a toast: `hold` keeps it off the screen. */
export type ToastGate = (request: ToastRequest) => "show" | "hold";
const gates = new WeakMap<AppStore, Set<ToastGate>>();

/** Sees every toast asked for, before the settings decide; the notification center records through it. */
export function gateToasts(app: AppStore, gate: ToastGate): () => void {
  const set = gates.get(app) ?? new Set<ToastGate>();
  gates.set(app, set);
  set.add(gate);
  return () => void set.delete(gate);
}

/**
 * Shows a toast through the client's stack; nothing happens while the toasts feature is not
 * installed or the settings turn them off. Any feature with the app store can call this.
 */
export function showToast(app: AppStore, request: ToastRequest): void {
  hubs.get(app)?.show(request);
}

/** A notice that stays until dismissed waits out a sheet; a failure never does. */
const waits = (toast: ToastRequest): boolean => toast.durationMs === 0 && toast.tone !== "danger";

/** The stack of one client; `show` follows the live settings. `dispose` removes it. */
export function createToastHub(
  app: AppStore,
  settings: () => ToastsConfig,
): { readonly hub: ToastHub; readonly dispose: () => void } {
  // The region shows what the queue holds; the settings' limit is enforced when adding so it can
  // change while the client runs.
  const queue = new ToastQueue<ToastRequest>({ maxVisibleToasts: 100 });
  // The toast layer is above every modal, so a notice that stays until dismissed would cover a sheet
  // the user opened. Such notices wait here, oldest first, until the last sheet closes. A failure
  // and a timed answer still show (at the sheet's free edge, see view.tsx): every click answers.
  let waiting: ToastRequest[] = [];
  const place = (toast: ToastRequest): void => {
    const ms = toast.durationMs ?? 0;
    queue.add(toast, ms > 0 ? { timeout: ms } : {});
    for (const stale of queue.visibleToasts.slice(
      hub.narrow ? settings().maxNarrow : settings().max,
    ))
      queue.close(stale.key);
  };
  const stopModals = modalsOpen.subscribe(() => {
    if (modalsOpen.get() > 0) {
      // Already on screen when a sheet opens: off it until the sheet closes.
      const covering = queue.visibleToasts.filter((toast) => waits(toast.content)).toReversed();
      for (const toast of covering) queue.close(toast.key);
      waiting = [...covering.map((toast) => toast.content), ...waiting];
      return;
    }
    const due = waiting;
    waiting = [];
    for (const toast of due) place(toast);
  });
  const hub: ToastHub = {
    queue,
    narrow: false,
    focusers: new Map(),
    focusNewest() {
      const newest = queue.visibleToasts.find((toast) => hub.focusers.has(toast.key));
      if (newest !== undefined) hub.focusers.get(newest.key)?.();
    },
    show(request) {
      const now = settings();
      if (request.text === "") return;
      let held = false;
      for (const gate of gates.get(app) ?? []) held = gate(request) === "hold" || held;
      if (held || !now.enabled) return;
      const sticky = request.tone === "danger" && now.stickyErrors;
      // The resolved time travels with the toast: its countdown bar needs it.
      const toast = { ...request, durationMs: request.durationMs ?? (sticky ? 0 : now.durationMs) };
      if (modalsOpen.get() > 0 && waits(toast)) waiting.push(toast);
      else place(toast);
    },
  };
  hubs.set(app, hub);
  return {
    hub,
    dispose() {
      stopModals();
      waiting = [];
      queue.clear();
      if (hubs.get(app) === hub) hubs.delete(app);
    },
  };
}
