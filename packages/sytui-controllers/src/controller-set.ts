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

export class ControllerSet<Controllers extends ControllerSetMap = ControllerSetMap> {
  readonly #controllers: Controllers;
  readonly #listeners = new Set<ControllerSetListener>();
  readonly #unsubscribers: (() => void)[] = [];
  #listenerFailure: ControllerError | null = null;
  #disposed = false;

  constructor(controllers: Controllers) {
    this.#controllers = controllers;
    for (const [name, controller] of Object.entries(controllers)) {
      this.#unsubscribers.push(
        controller.subscribe((snapshot) => {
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
            }
          }
        }),
      );
    }
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get listenerFailure(): ControllerError | null {
    return this.#listenerFailure;
  }

  controller<Name extends keyof Controllers>(name: Name): Controllers[Name] {
    return this.#controllers[name];
  }

  snapshot<Name extends keyof Controllers>(name: Name): Controllers[Name]["snapshot"] {
    return this.#controllers[name].snapshot;
  }

  subscribe(listener: ControllerSetListener): () => void {
    if (this.#disposed) return () => undefined;
    if (this.#listeners.size >= MAX_CONTROLLER_LISTENERS) {
      throw new ControllerInputError(`at most ${MAX_CONTROLLER_LISTENERS} listeners are supported`);
    }
    this.#listeners.add(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      this.#listeners.delete(listener);
    };
  }

  dispatch(
    name: string,
    input: ControllerInput,
  ): ControllerResult<ControllerDispatch<ControllerSnapshot>> {
    if (this.#disposed) return failure(activeError("controller-set.dispatch"));
    const controller = this.#controllers[name];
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
    return controller.dispatch(input);
  }

  dispose(): ControllerResult<null> {
    if (this.#disposed) return success(null);
    this.#disposed = true;
    for (const unsubscribe of this.#unsubscribers.splice(0)) unsubscribe();
    this.#listeners.clear();
    return success(null);
  }
}
