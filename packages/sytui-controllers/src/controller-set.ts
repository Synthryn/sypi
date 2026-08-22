import {
  activeError,
  type Controller,
  type ControllerDispatch,
  type ControllerError,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  ControllerInputError,
  MAX_CONTROLLER_LISTENERS,
  describeCause,
  errorRecord,
  failure,
  success,
} from "./shared.ts";

/** A named collection of caller-owned controllers with one observation seam. */
export type ControllerSetMap = Readonly<Record<string, Controller<ControllerSnapshot>>>;

export type ControllerSetListener = (name: string, snapshot: ControllerSnapshot) => void;

function releaseSubscriptions(
  unsubscribers: readonly (() => void)[],
  operation: string,
  failedUnsubscribers: (() => void)[] = [],
): ControllerError | null {
  let failureResult: ControllerError | null = null;
  for (const unsubscribe of unsubscribers) {
    try {
      unsubscribe();
    } catch (cause: unknown) {
      failedUnsubscribers.push(unsubscribe);
      failureResult ??= errorRecord(
        "controller-listener-failed",
        operation,
        ["a non-throwing subscription cleanup callback"],
        [describeCause(cause)],
        "repair the controller subscription cleanup before disposing again",
      );
    }
  }
  return failureResult;
}

export class ControllerSet<Controllers extends ControllerSetMap = ControllerSetMap> {
  readonly #controllers: ReadonlyMap<string, Controller<ControllerSnapshot>>;
  readonly #listeners = new Set<ControllerSetListener>();
  readonly #listenerSubscriptions = new Map<ControllerSetListener, number>();
  readonly #unsubscribers: (() => void)[] = [];
  #listenerFailure: ControllerError | null = null;
  #disposeFailure: ControllerError | null = null;
  #disposed = false;

  constructor(controllers: Controllers) {
    const controllerMap = new Map<string, Controller<ControllerSnapshot>>();
    for (const name of Object.keys(controllers)) {
      controllerMap.set(name, controllers[name]);
    }
    this.#controllers = controllerMap;
    try {
      for (const [name, controller] of this.#controllers) {
        this.#unsubscribers.push(
          controller.subscribe((snapshot) => {
            if (this.#disposed) return;
            const listeners = [...this.#listeners];
            for (const listener of listeners) {
              try {
                listener(name, snapshot);
              } catch (cause: unknown) {
                this.#listenerFailure ??= errorRecord(
                  "controller-listener-failed",
                  "controller-set.notify",
                  ["a non-throwing subscriber"],
                  [describeCause(cause)],
                  "repair or remove the subscriber before dispatching again",
                );
                this.#listeners.delete(listener);
                this.#listenerSubscriptions.delete(listener);
              }
            }
          }),
        );
      }
    } catch (cause: unknown) {
      const failedUnsubscribers: (() => void)[] = [];
      let rollbackFailure = releaseSubscriptions(
        this.#unsubscribers.splice(0),
        "controller-set.setup",
        failedUnsubscribers,
      );
      if (rollbackFailure !== null && failedUnsubscribers.length > 0) {
        rollbackFailure = releaseSubscriptions(failedUnsubscribers, "controller-set.setup");
      }
      if (rollbackFailure !== null) {
        throw new Error("controller set subscription setup and rollback failed", { cause });
      }
      throw cause;
    }
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get listenerFailure(): ControllerError | null {
    return this.#listenerFailure;
  }

  controller<Name extends keyof Controllers>(name: Name): Controllers[Name];
  controller(name: string): Controller<ControllerSnapshot> | undefined;
  controller(name: string): Controller<ControllerSnapshot> | undefined {
    return this.#controllers.get(name);
  }

  snapshot<Name extends keyof Controllers>(name: Name): Controllers[Name]["snapshot"];
  snapshot(name: string): ControllerSnapshot | undefined;
  snapshot(name: string): ControllerSnapshot | undefined {
    return this.#controllers.get(name)?.snapshot;
  }

  subscribe(listener: ControllerSetListener): () => void {
    if (this.#disposed) return () => undefined;
    const subscriptions = this.#listenerSubscriptions.get(listener) ?? 0;
    if (subscriptions === 0 && this.#listeners.size >= MAX_CONTROLLER_LISTENERS) {
      throw new ControllerInputError(`at most ${MAX_CONTROLLER_LISTENERS} listeners are supported`);
    }
    this.#listeners.add(listener);
    this.#listenerSubscriptions.set(listener, subscriptions + 1);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const current = this.#listenerSubscriptions.get(listener);
      if (current === undefined || current <= 1) {
        this.#listenerSubscriptions.delete(listener);
        this.#listeners.delete(listener);
      } else {
        this.#listenerSubscriptions.set(listener, current - 1);
      }
    };
  }

  dispatch(
    name: string,
    input: ControllerInput,
  ): ControllerResult<ControllerDispatch<ControllerSnapshot>> {
    if (this.#disposed) return failure(activeError("controller-set.dispatch"));
    const controller = this.#controllers.get(name);
    if (controller === undefined) {
      return Object.freeze({
        ok: false as const,
        error: {
          code: "controller-invalid-input" as const,
          operation: "controller-set.dispatch",
          expected: Object.freeze(["a registered controller name"]),
          received: Object.freeze([name]),
          remedy: "register the controller before dispatching input",
          redacted: true as const,
        },
      });
    }
    try {
      return controller.dispatch(input);
    } catch (cause: unknown) {
      return failure(
        errorRecord(
          "controller-invalid-input",
          "controller-set.dispatch",
          ["a controller that returns a typed dispatch result"],
          [describeCause(cause)],
          "repair the registered controller before dispatching input",
        ),
      );
    }
  }

  dispose(): ControllerResult<null> {
    if (this.#disposed) {
      if (this.#disposeFailure === null) return success(null);
      const failedUnsubscribers: (() => void)[] = [];
      const retryFailure = releaseSubscriptions(
        this.#unsubscribers.splice(0),
        "controller-set.dispose",
        failedUnsubscribers,
      );
      this.#unsubscribers.push(...failedUnsubscribers);
      if (retryFailure === null) {
        this.#disposeFailure = null;
        return success(null);
      }
      this.#disposeFailure = retryFailure;
      return failure(retryFailure);
    }
    this.#disposed = true;
    this.#listeners.clear();
    this.#listenerSubscriptions.clear();
    const failedUnsubscribers: (() => void)[] = [];
    let cleanupFailure: ControllerError | null = null;
    try {
      cleanupFailure = releaseSubscriptions(
        this.#unsubscribers.splice(0),
        "controller-set.dispose",
        failedUnsubscribers,
      );
    } finally {
      this.#listeners.clear();
      this.#listenerSubscriptions.clear();
    }
    this.#unsubscribers.push(...failedUnsubscribers);
    if (cleanupFailure !== null) {
      this.#disposeFailure = cleanupFailure;
      this.#listenerFailure ??= cleanupFailure;
      return failure(cleanupFailure);
    }
    return success(null);
  }
}
