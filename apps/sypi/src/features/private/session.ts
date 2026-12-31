import type { RuntimeControl } from "../../runtime/control.ts";
import type { NamedSession } from "../../runtime/named-session.ts";

/**
 * Private sessions: the ones this run starts while `session.private` is on are erased when it ends.
 * A session the run only opened (the one the runtime resumed, or one picked in the library) is
 * never tracked, so nothing saved earlier is lost.
 */
export interface PrivateSessions {
  /** The control, with every session it starts while private remembered. */
  track(control: RuntimeControl): RuntimeControl;
  /** `id` as a session to open; one started in its place while private is remembered too. */
  named(id: string | undefined): NamedSession | undefined;
  /** Whether `erase` would erase this session. */
  erases(id: string): boolean;
  /** Erases the remembered sessions if still private; undefined when there were none. */
  erase(control: RuntimeControl): Promise<Erased | undefined>;
}

export interface Erased {
  /** Something private is still saved. */
  readonly kept: boolean;
  /** The line that says so, or that says nothing was recorded. */
  readonly message: string;
}

const keeps = (why: string): Erased => ({ kept: true, message: `private session kept: ${why}` });

export function privateSessions(isPrivate: () => boolean): PrivateSessions {
  const started = new Set<string>();
  const note = <R extends { readonly ok: boolean; readonly sessionId?: string }>(result: R): R => {
    if (result.ok && result.sessionId !== undefined && isPrivate()) started.add(result.sessionId);
    return result;
  };
  return {
    track(control) {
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
          return Reflect.get(target, key);
        },
      });
    },
    named: (id) =>
      id === undefined
        ? undefined
        : {
            id,
            private: isPrivate(),
            started: (sessionId) => void note({ ok: true, sessionId }),
          },
    erases: (id) => isPrivate() && started.has(id),
    async erase(control) {
      if (!isPrivate() || started.size === 0) return undefined;
      const remove = control.library?.remove;
      if (remove === undefined) return keeps("this runtime cannot delete sessions");
      const ids = [...started]; // the new session below saves nothing and is not one of them
      // The runtime refuses to delete the session it serves: move to a new one first.
      const away = await control.newSession?.();
      if (away?.ok !== true) {
        return keeps(away === undefined ? "this runtime cannot start sessions" : away.reason);
      }
      let kept: Erased | undefined;
      for (const id of ids) {
        const result = await remove({ id });
        if (!result.ok) kept ??= keeps(result.reason);
      }
      return (
        kept ?? { kept: false, message: "private session erased: nothing from it was recorded" }
      );
    },
  };
}
