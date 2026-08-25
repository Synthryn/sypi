import type { EventBus } from "../event-bus.ts";
import { STALE_EXTENSION_CONTEXT_MESSAGE } from "./runtime-types.ts";
import type { Extension, ExtensionFactory, ExtensionRuntime } from "./types.ts";

export interface ExtensionLoadResult {
  extension: Extension | null;
  error: string | null;
  stale?: boolean;
}

const extensionActivations = new WeakMap<
  ExtensionRuntime,
  Map<string, Promise<ExtensionLoadResult>>
>();
const extensionActivationQueues = new WeakMap<ExtensionRuntime, Promise<void>>();

function activationMapFor(runtime: ExtensionRuntime): Map<string, Promise<ExtensionLoadResult>> {
  const existing = extensionActivations.get(runtime);
  if (existing !== undefined) return existing;
  const created = new Map<string, Promise<ExtensionLoadResult>>();
  extensionActivations.set(runtime, created);
  return created;
}

function queueExtensionActivation<T>(
  runtime: ExtensionRuntime,
  activation: () => Promise<T>,
): Promise<T> {
  const previous = extensionActivationQueues.get(runtime) ?? Promise.resolve();
  const current = previous.then(activation, activation);
  const settled = current.then(
    () => undefined,
    () => undefined,
  );
  extensionActivationQueues.set(runtime, settled);
  void settled.then(() => {
    if (extensionActivationQueues.get(runtime) === settled) {
      extensionActivationQueues.delete(runtime);
    }
    return undefined;
  });
  return current;
}

export function deduplicateExtensionActivation(
  runtime: ExtensionRuntime,
  key: string,
  activation: () => Promise<ExtensionLoadResult>,
): Promise<ExtensionLoadResult> {
  const activations = activationMapFor(runtime);
  const existing = activations.get(key);
  if (existing !== undefined) return existing;

  const current = queueExtensionActivation(runtime, activation);
  activations.set(key, current);
  void current.then(
    () => {
      if (activations.get(key) === current) activations.delete(key);
      return undefined;
    },
    () => {
      if (activations.get(key) === current) activations.delete(key);
      return undefined;
    },
  );
  return current;
}

export function createExtensionRuntimeScope(
  runtime: ExtensionRuntime,
  eventBus: EventBus,
): {
  runtime: ExtensionRuntime;
  eventBus: EventBus;
  close: () => void;
} {
  let closed = false;
  const disposers: Array<() => void> = [];
  const scopedRuntime = new Proxy(runtime, {
    get(target, property, receiver) {
      if (property === "assertActive") {
        return (): void => {
          if (closed) throw new Error(STALE_EXTENSION_CONTEXT_MESSAGE);
          target.assertActive();
        };
      }
      return Reflect.get(target, property, receiver);
    },
  });
  const scopedEventBus: EventBus = {
    emit: (channel, data) => eventBus.emit(channel, data),
    on: (channel, handler) => {
      const dispose = eventBus.on(channel, handler);
      const trackedDispose = (): void => {
        const index = disposers.indexOf(trackedDispose);
        if (index !== -1) disposers.splice(index, 1);
        dispose();
      };
      disposers.push(trackedDispose);
      return trackedDispose;
    },
  };
  return {
    runtime: scopedRuntime,
    eventBus: scopedEventBus,
    close: () => {
      closed = true;
      for (const dispose of disposers.splice(0)) dispose();
    },
  };
}

export function restoreFailedExtensionRuntime(
  runtime: ExtensionRuntime,
  pendingProviderRegistrations: ExtensionRuntime["pendingProviderRegistrations"],
  pendingNativeProviderRegistrations: ExtensionRuntime["pendingNativeProviderRegistrations"],
  flagValues: ReadonlyMap<string, boolean | string>,
): void {
  runtime.pendingProviderRegistrations = pendingProviderRegistrations;
  runtime.pendingNativeProviderRegistrations = pendingNativeProviderRegistrations;
  runtime.flagValues.clear();
  for (const [name, value] of flagValues) runtime.flagValues.set(name, value);
}

export type { ExtensionFactory };
