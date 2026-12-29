import { run } from "@synthryn/sytui";
import { rawForLinear } from "./features/linear/support.ts";
import type { AppStore } from "./state/app-state.ts";
import { queueThrough } from "./features/terminal-status/osc.ts";
import { signal } from "./runtime/signal.ts";

/**
 * Tells the terminal where the session works (OSC 7), so that new tabs start there: after `ready`,
 * which must come after SyTUI's own report of the process directory, and at each change. Returns
 * the way to stop. The published SyTUI has no `setWorkingDirectory`.
 */
export function followWorkspace(
  app: object,
  store: Pick<AppStore, "get" | "subscribe">,
  ready: Promise<unknown>,
): () => void {
  const live: { readonly setWorkingDirectory?: (path: string) => void } | undefined = app;
  let reported: string | undefined;
  let stopped = false;
  let stop: (() => void) | undefined;
  const report = (): void => {
    const path = store.get().runtime?.workspace;
    // A control character would end the sequence early, and SyTUI refuses the path.
    if (path === undefined || path === reported || /\p{Cc}/u.test(path)) return;
    reported = path;
    live?.setWorkingDirectory?.(path);
  };
  void ready.then(
    () => {
      if (stopped) return;
      stop = store.subscribe(report);
      report();
      return undefined;
    },
    () => undefined, // an app that closed before its first frame has no terminal to tell
  );
  return () => {
    stopped = true;
    stop?.();
  };
}

/** SyTUI's `run`, with what SyPi ties to the terminal for as long as that app holds it. */
export function runAttached(
  store: AppStore,
  root: Parameters<typeof run>[0],
  options: NonNullable<Parameters<typeof run>[1]>,
): ReturnType<typeof run> {
  const [drawn, firstDraw] = signal();
  const app = run(root, {
    ...options,
    onCommitted: (...committed) => {
      firstDraw();
      options.onCommitted?.(...committed);
    },
  });
  queueThrough(app);
  // The published SyTUI's options have no `linear`.
  const restore = rawForLinear((options as { readonly linear?: boolean }).linear === true);
  const unfollow = followWorkspace(
    app,
    store,
    drawn.then(() => app.whenIdle()),
  );
  const detach = (): void => {
    unfollow();
    queueThrough(undefined);
    restore();
  };
  void app.waitUntilExit().then(detach, detach);
  return app;
}
