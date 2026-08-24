import type { SytuiApp } from "./facade-types.ts";
import { cleanupInputBindingOperations } from "./input-clipboard.ts";

const MAX_INPUT_BINDING_CLEANUP_FAILURES = 16;
const INPUT_BINDING_CLEANUP_FAILURE_MESSAGE = "SyTUI input binding cleanup failed";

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
    cleanup();
    cleaned = true;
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
      const cleanupFailures: unknown[] = [];
      const operationFailures: unknown[] = [];
      let result: Awaited<ReturnType<SytuiApp<State>["run"]>> | undefined;
      try {
        result = await app.run();
      } catch (cause: unknown) {
        operationFailures.push(cause);
      }
      attemptCleanup(release, cleanupFailures);
      if (cleanupFailures.length > 0) await attemptClose(app, operationFailures);
      throwLifecycleFailures(cleanupFailures, operationFailures);
      if (result === undefined) throw new Error("SyTUI application run returned no receipt");
      return result;
    },
    close: async (): ReturnType<SytuiApp<State>["close"]> => {
      const cleanupFailures: unknown[] = [];
      const operationFailures: unknown[] = [];
      attemptCleanup(release, cleanupFailures);
      let result: Awaited<ReturnType<SytuiApp<State>["close"]>> | undefined;
      try {
        result = await app.close();
      } catch (cause: unknown) {
        operationFailures.push(cause);
      }
      throwLifecycleFailures(cleanupFailures, operationFailures);
      if (result === undefined) throw new Error("SyTUI application close returned no report");
      return result;
    },
    invalidate: (): ReturnType<SytuiApp<State>["invalidate"]> => app.invalidate(),
    whenIdle: (): ReturnType<SytuiApp<State>["whenIdle"]> => app.whenIdle(),
    dispose: async (): ReturnType<SytuiApp<State>["dispose"]> => {
      const cleanupFailures: unknown[] = [];
      const operationFailures: unknown[] = [];
      attemptCleanup(release, cleanupFailures);
      let result: Awaited<ReturnType<SytuiApp<State>["dispose"]>> | undefined;
      try {
        result = await app.close();
      } catch (cause: unknown) {
        operationFailures.push(cause);
      }
      throwLifecycleFailures(cleanupFailures, operationFailures);
      if (result === undefined) throw new Error("SyTUI application dispose returned no report");
      return result;
    },
  });
}

function attemptCleanup(cleanup: () => void, failures: unknown[]): void {
  try {
    cleanup();
  } catch (cause: unknown) {
    failures.push(cause);
  }
}

async function attemptClose<State>(app: SytuiApp<State>, failures: unknown[]): Promise<void> {
  try {
    await app.close();
  } catch (cause: unknown) {
    failures.push(cause);
  }
}

function throwLifecycleFailures(
  cleanupFailures: readonly unknown[],
  operationFailures: readonly unknown[],
): void {
  if (cleanupFailures.length === 0 && operationFailures.length === 0) return;
  if (cleanupFailures.length === 0 && operationFailures.length === 1) {
    throw operationFailures[0];
  }
  if (operationFailures.length === 0 && cleanupFailures.length === 1) {
    throw cleanupFailures[0];
  }
  throw new AggregateError(
    [...cleanupFailures, ...operationFailures].slice(0, MAX_INPUT_BINDING_CLEANUP_FAILURES),
    INPUT_BINDING_CLEANUP_FAILURE_MESSAGE,
  );
}
