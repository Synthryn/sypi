import { useRef, useSyncExternalStore } from "react";
import type { LibrarySession } from "../runtime/control.ts";
import type { AppStore } from "../state/app-state.ts";
import type { ClientState, ClientStore } from "../state/client-store.ts";

/**
 * Links an `AppStore` to its `ClientStore` when `sidebarsFeature` installs so shell surfaces
 * (header, left sessions sidebar, right rail) read live session/todo/change/job data without
 * widening `AppProps` or mutating `AppState`.
 */
const clients = new WeakMap<AppStore, ClientStore>();
const listeners = new Set<() => void>();
let version = 0;

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

const recents = new WeakMap<AppStore, () => Promise<readonly LibrarySession[]>>();

/** Where the session list reads saved sessions from; the runtime's library, when it has one. */
export function setRecentLoader(
  app: AppStore,
  load: (() => Promise<readonly LibrarySession[]>) | undefined,
): void {
  if (load === undefined) recents.delete(app);
  else recents.set(app, load);
  notify();
}

export const getRecentLoader = (app: AppStore) => recents.get(app);

export function bindShellClient(app: AppStore, client: ClientStore): () => void {
  clients.set(app, client);
  notify();
  return () => {
    if (clients.get(app) === client) {
      clients.delete(app);
      notify();
    }
  };
}

export function getShellClient(app: AppStore): ClientStore | undefined {
  return clients.get(app);
}

export function useShellClient(app: AppStore, explicit?: ClientStore): ClientStore | undefined {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => version,
  );
  return explicit ?? clients.get(app);
}

const NOOP_SUBSCRIBE = () => () => undefined;

/** Subscribe to a slice of an optional `ClientStore`, returning `fallback` when none is bound. */
export function useClientSlice<T>(
  client: ClientStore | undefined,
  select: (state: ClientState) => T,
  fallback: T,
  equal: (a: T, b: T) => boolean = Object.is,
): T {
  const last = useRef<{ readonly value: T } | undefined>(undefined);
  return useSyncExternalStore(
    client === undefined ? NOOP_SUBSCRIBE : (listener) => client.subscribe(listener),
    () => {
      const value = client === undefined ? fallback : select(client.get());
      if (last.current !== undefined && equal(last.current.value, value)) {
        return last.current.value;
      }
      last.current = { value };
      return value;
    },
  );
}
