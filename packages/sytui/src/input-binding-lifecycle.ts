import type { SytuiApp } from "./facade-types.ts";
import { cleanupInputBindingOperations } from "./input-clipboard.ts";

export function bindInputBindingLifecycle<State>(
  app: SytuiApp<State>,
  interactionOptions: object | undefined,
): SytuiApp<State> {
  return withInputBindingCleanup(app, () => cleanupInputBindingOperations(interactionOptions));
}

function withInputBindingCleanup<State>(
  app: SytuiApp<State>,
  cleanup: () => void,
): SytuiApp<State> {
  let cleaned = false;
  const release = (): void => {
    if (cleaned) return;
    cleaned = true;
    cleanup();
  };
  return Object.freeze({
    get snapshot(): SytuiApp<State>["snapshot"] {
      return app.snapshot;
    },
    interaction: app.interaction,
    keymap: app.keymap,
    styleEnvironment: app.styleEnvironment,
    get lastError(): unknown {
      return app.lastError;
    },
    start: (): ReturnType<SytuiApp<State>["start"]> => app.start(),
    step: (): ReturnType<SytuiApp<State>["step"]> => app.step(),
    run: async (): ReturnType<SytuiApp<State>["run"]> => {
      try {
        return await app.run();
      } finally {
        release();
      }
    },
    close: async (): ReturnType<SytuiApp<State>["close"]> => {
      release();
      return app.close();
    },
    invalidate: (): ReturnType<SytuiApp<State>["invalidate"]> => app.invalidate(),
    whenIdle: (): ReturnType<SytuiApp<State>["whenIdle"]> => app.whenIdle(),
    dispose: async (): ReturnType<SytuiApp<State>["dispose"]> => {
      release();
      return app.dispose();
    },
  });
}
