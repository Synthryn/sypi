import type { ControlResult, RuntimeControl } from "../../runtime/control.ts";
import type { NamedSession } from "../../runtime/named-session.ts";
import type { AppStore } from "../../state/app-state.ts";
import { createStore, type Store } from "../../state/create-store.ts";

/**
 * Private sessions: the ones this run starts while `session.private` is on are erased when it ends.
 * A session the run only opened (one it continued or picked in the library) is never tracked, so
 * nothing saved earlier is lost.
 */
export interface PrivateSessions {
  /**
   * The control, with every session it starts while private remembered, and every other session
   * that something is sent in; `served` says which one is open.
   */
  track(
    control: RuntimeControl,
    served: { readonly sessionId: string | undefined },
  ): RuntimeControl;
  /** `id` as a session to open, or a new one for a private window without an id; one started is remembered. */
  named(id: string | undefined): NamedSession;
  /** The sessions `erase` would erase while private. */
  readonly started: Pick<Store<readonly string[]>, "get" | "subscribe">;
  /** Whether `erase` would erase this session. */
  erases(id: string): boolean;
  /** Erases the remembered sessions if still private; undefined when there is nothing to say. */
  erase(control: RuntimeControl): Promise<Erased | undefined>;
}

export interface Erased {
  /** Something sent in this run is still saved. */
  readonly kept: boolean;
  /** The line that says so, or that says what was erased. */
  readonly message: string;
}

const SENDS = ["send", "shell", "steer"] as const;
const NEVER_USED = "private session erased: nothing from it was recorded";
const ERASED =
  "private session erased: its messages are deleted; usage records and permissions you gave stay";

const kept = (why: string): string => `private session kept: ${why}`;

export function privateSessions(isPrivate: () => boolean): PrivateSessions {
  const started = createStore<readonly string[]>([]);
  /** Sessions that stay and hold something this run sent. */
  const others = new Set<string>();
  /** Whether something was sent in a session that `erase` erases, or that was deleted before it. */
  let used = false;
  const note = <R extends { readonly ok: boolean; readonly sessionId?: string }>(result: R): R => {
    const { ok, sessionId } = result;
    if (ok && sessionId !== undefined && isPrivate() && !started.get().includes(sessionId))
      started.set([...started.get(), sessionId]);
    return result;
  };
  const noteSent = (id: string | undefined): void => {
    if (id !== undefined && isPrivate() && !started.get().includes(id)) others.add(id);
  };
  const eraseStarted = async (control: RuntimeControl): Promise<string> => {
    const ids = started.get(); // the new session below saves nothing and is not one of them
    const remove = control.library?.remove;
    if (remove === undefined) return kept("this runtime cannot delete sessions");
    // The runtime refuses to delete the session it serves: move to a new one first. Work in it, or in
    // another window, does not hold that up; the runtime refuses to delete one that is at work.
    const away = await control.newSession?.({ leaveRunning: true });
    if (away?.ok !== true)
      return kept(away === undefined ? "this runtime cannot start sessions" : away.reason);
    let refused: string | undefined;
    let saved = used;
    for (const id of ids) {
      const result = await remove({ id });
      if (!result.ok) refused ??= kept(result.reason);
      else saved ||= result.missing !== true;
    }
    return refused ?? (saved ? ERASED : NEVER_USED);
  };
  return {
    track(control, served) {
      return new Proxy(control, {
        get(target, key) {
          // Read now, not when wrapping: before the runtime attaches, the stand-in has none of these.
          const { newSession, fork, handoff } = target;
          if (key === "newSession" && newSession !== undefined)
            return async (...args: Parameters<typeof newSession>) =>
              note(await newSession(...args));
          if (key === "fork" && fork !== undefined)
            return {
              ...fork,
              fork: async (...args: Parameters<typeof fork.fork>) => note(await fork.fork(...args)),
            };
          if (key === "handoff" && handoff !== undefined)
            return {
              ...handoff,
              start: async (...args: Parameters<typeof handoff.start>) =>
                note(await handoff.start(...args)),
            };
          const value: unknown = Reflect.get(target, key);
          if (typeof value === "function" && SENDS.some((name) => name === key))
            return async (...args: unknown[]) => {
              const before = served.sessionId;
              try {
                const result = (await Reflect.apply(value, target, args)) as ControlResult;
                used ||= result.ok && started.get().includes(before ?? served.sessionId ?? "");
                return result;
              } finally {
                // Refused too: a message whose reply was lost may have been taken. While the runtime
                // still starts no session is served, and the message waits for the one that will be.
                noteSent(before ?? served.sessionId);
              }
            };
          return value;
        },
      });
    },
    named: (id) => ({
      id,
      get private() {
        return isPrivate();
      },
      started: (sessionId) => void note({ ok: true, sessionId }),
    }),
    started,
    erases: (id) => isPrivate() && started.get().includes(id),
    async erase(control) {
      if (!isPrivate()) return undefined;
      const said = started.get().length === 0 ? undefined : await eraseStarted(control);
      if (others.size === 0)
        return said === undefined
          ? undefined
          : { kept: said !== ERASED && said !== NEVER_USED, message: said };
      const staying = `what you sent in session ${[...others].join(", ")} is kept: this private run did not start it`;
      return {
        kept: true,
        message: said === undefined || said === NEVER_USED ? staying : `${said}\n${staying}`,
      };
    },
  };
}

/** Tells the status line which sessions are erased at the end. */
export function syncErased(privates: Pick<PrivateSessions, "started">, app: AppStore): void {
  const sync = (): void => app.set((state) => ({ ...state, erasedAtEnd: privates.started.get() }));
  sync();
  privates.started.subscribe(sync);
}
