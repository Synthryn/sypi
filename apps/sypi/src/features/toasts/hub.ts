import { ToastQueue } from "sytui";
import type { ToastsConfig } from "../../config/domains/toasts.ts";
import type { AppStore } from "../../state/app-state.ts";

export type ToastTone = "info" | "success" | "warning" | "danger";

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
}

export interface ToastHub {
  readonly queue: ToastQueue<ToastRequest>;
  show(request: ToastRequest): void;
}

const hubs = new WeakMap<AppStore, ToastHub>();

/**
 * Shows a toast through the client's stack; nothing happens while the toasts feature is not
 * installed or the settings turn them off. Any feature with the app store can call this.
 */
export function showToast(app: AppStore, request: ToastRequest): void {
  hubs.get(app)?.show(request);
}

/** The stack of one client; `show` follows the live settings. `dispose` removes it. */
export function createToastHub(
  app: AppStore,
  settings: () => ToastsConfig,
): { readonly hub: ToastHub; readonly dispose: () => void } {
  // The region shows what the queue holds; the settings' limit is enforced when adding so it can
  // change while the client runs.
  const queue = new ToastQueue<ToastRequest>({ maxVisibleToasts: 100 });
  const hub: ToastHub = {
    queue,
    show(request) {
      const now = settings();
      if (!now.enabled || request.text === "") return;
      const sticky = request.tone === "danger" && now.stickyErrors;
      const ms = request.durationMs ?? (sticky ? 0 : now.durationMs);
      queue.add(request, ms > 0 ? { timeout: ms } : {});
      for (const stale of queue.visibleToasts.slice(now.max)) queue.close(stale.key);
    },
  };
  hubs.set(app, hub);
  return {
    hub,
    dispose() {
      queue.clear();
      if (hubs.get(app) === hub) hubs.delete(app);
    },
  };
}
