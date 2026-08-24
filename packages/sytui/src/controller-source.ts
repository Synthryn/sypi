import type { ControllerSet, ControllerSetMap } from "@sytui/controllers";
import { SytuiAppError, type SytuiError } from "./errors.ts";
import type { AppSource, RenderContext, UIElement } from "./public-types.ts";

/** Named controllers accepted by the source bridge. */
export type SytuiControllerMap = ControllerSetMap;

/** A controller set or a caller-owned map of independently subscribed controllers. */
export type SytuiControllerSourceInput<Controllers extends SytuiControllerMap> =
  | ControllerSet<Controllers>
  | Controllers;

/** Options for connecting controller notifications to an application source. */
export interface SytuiControllerSourceOptions<State, Controllers extends SytuiControllerMap> {
  readonly controllers: SytuiControllerSourceInput<Controllers>;
  readonly source: AppSource<State>;
}

/** An application source whose invalidation follows one or more controllers. */
export interface SytuiControllerSource<State> extends AppSource<State> {
  /** The first listener failure observed after a coalesced notification. */
  readonly listenerFailure: SytuiError | null;
}

/**
 * Connect caller-owned controllers to an application source.
 *
 * Controller and source notifications are coalesced into one microtask, so a
 * synchronous batch of mutations causes one render invalidation. Disposing
 * the returned source removes only the subscriptions it created; controllers
 * remain owned by the caller.
 */
export function createControllerSource<State, Controllers extends SytuiControllerMap>(
  options: SytuiControllerSourceOptions<State, Controllers>,
): SytuiControllerSource<State> {
  let disposed = false;
  let notificationPending = false;
  let listenerFailure: SytuiError | null = null;
  const listeners = new Set<() => void>();
  const unsubscribeControllers: (() => void)[] = [];

  const notify = (): void => {
    if (disposed || notificationPending) return;
    notificationPending = true;
    queueMicrotask(() => {
      notificationPending = false;
      if (disposed) return;
      const pendingListeners = new Set<() => void>(listeners);
      for (const listener of pendingListeners) {
        try {
          listener();
        } catch (cause: unknown) {
          listenerFailure ??= new SytuiAppError({
            code: "SYTUI_CONTROLLER_SOURCE_LISTENER_FAILED",
            message: "sytui controller source listener failed after invalidation",
            remedy: "repair or remove the controller source listener before subscribing again",
            cause,
          });
          listeners.delete(listener);
        }
      }
    });
  };

  let unsubscribeSource: (() => void) | undefined;
  try {
    unsubscribeSource = options.source.subscribe(notify);
    if (isControllerSet(options.controllers)) {
      unsubscribeControllers.push(options.controllers.subscribe(() => notify()));
    } else {
      for (const controller of Object.values(options.controllers)) {
        unsubscribeControllers.push(controller.subscribe(() => notify()));
      }
    }
  } catch (cause: unknown) {
    unsubscribeSource?.();
    for (const unsubscribe of unsubscribeControllers.splice(0)) unsubscribe();
    throw cause;
  }

  const bridge: SytuiControllerSource<State> = {
    get listenerFailure(): SytuiError | null {
      return listenerFailure;
    },
    getSnapshot: (): State => options.source.getSnapshot(),
    render: (state: State, context?: RenderContext): UIElement =>
      options.source.render(state, context),
    subscribe: (listener: () => void): (() => void) => {
      if (disposed) return () => undefined;
      listeners.add(listener);
      let subscribed = true;
      return (): void => {
        if (!subscribed) return;
        subscribed = false;
        listeners.delete(listener);
      };
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      notificationPending = false;
      unsubscribeSource?.();
      unsubscribeSource = undefined;
      for (const unsubscribe of unsubscribeControllers.splice(0)) unsubscribe();
      listeners.clear();
      options.source.dispose();
    },
  };

  return Object.freeze(bridge);
}

function isControllerSet<Controllers extends SytuiControllerMap>(
  input: SytuiControllerSourceInput<Controllers>,
): input is ControllerSet<Controllers> {
  if (typeof input !== "object" || input === null) return false;
  return (
    typeof Reflect.get(input, "subscribe") === "function" &&
    typeof Reflect.get(input, "controller") === "function" &&
    typeof Reflect.get(input, "snapshot") === "function" &&
    typeof Reflect.get(input, "dispatch") === "function" &&
    typeof Reflect.get(input, "dispose") === "function"
  );
}
