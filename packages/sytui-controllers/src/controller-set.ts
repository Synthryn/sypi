import {
  type Controller,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  success,
} from "./shared.ts";

/** A named collection of caller-owned controllers with one observation seam. */
export type ControllerSetMap = Readonly<Record<string, Controller<ControllerSnapshot>>>;

export type ControllerSetListener = (name: string, snapshot: ControllerSnapshot) => void;

export class ControllerSet<Controllers extends ControllerSetMap = ControllerSetMap> {
  readonly #controllers: Controllers;
  readonly #listeners = new Set<ControllerSetListener>();
  readonly #unsubscribers: (() => void)[] = [];
  #disposed = false;

  constructor(controllers: Controllers) {
    this.#controllers = controllers;
    for (const [name, controller] of Object.entries(controllers)) {
      this.#unsubscribers.push(
        controller.subscribe((snapshot) => {
          for (const listener of this.#listeners) listener(name, snapshot);
        }),
      );
    }
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  controller<Name extends keyof Controllers>(name: Name): Controllers[Name] {
    return this.#controllers[name];
  }

  snapshot<Name extends keyof Controllers>(name: Name): Controllers[Name]["snapshot"] {
    return this.#controllers[name].snapshot;
  }

  subscribe(listener: ControllerSetListener): () => void {
    if (this.#disposed) return () => undefined;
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
    if (this.#disposed) {
      return (
        this.#controllers[name]?.dispatch(input) ??
        Object.freeze({
          ok: false as const,
          error: {
            code: "controller-disposed" as const,
            operation: "controller-set.dispatch",
            expected: Object.freeze(["a named controller"]),
            received: Object.freeze([name]),
            remedy: "dispatch before disposing the controller set",
            redacted: true as const,
          },
        })
      );
    }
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
    const failures = Object.values(this.#controllers)
      .map((controller) => controller.dispose())
      .filter((result) => !result.ok);
    const firstFailure = failures[0];
    return firstFailure === undefined ? success(null) : firstFailure;
  }
}
