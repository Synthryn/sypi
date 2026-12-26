import type { RuntimeControl } from "../../runtime/control.ts";

/**
 * Private sessions: the ones this run starts while `session.private` is on are erased when it ends.
 * A session the run only opened (the one the runtime resumed, or one picked in the library) is
 * never tracked, so nothing saved earlier is lost.
 */
export interface PrivateSessions {
  /** The control, with every session it starts while private remembered. */
  track(control: RuntimeControl): RuntimeControl;
  /** Erases the remembered sessions if still private; returns the line to print on exit. */
  erase(control: RuntimeControl): Promise<string | undefined>;
}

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
    async erase(control) {
      if (!isPrivate() || started.size === 0) return undefined;
      const remove = control.library?.remove;
      if (remove === undefined) return "private session kept: this runtime cannot delete sessions";
      const ids = [...started]; // the new session below saves nothing and is not one of them
      // The runtime refuses to delete the session it serves: move to a new one first.
      const away = await control.newSession?.();
      if (away?.ok !== true) {
        return `private session kept: ${away === undefined ? "this runtime cannot start sessions" : away.reason}`;
      }
      let kept: string | undefined;
      for (const id of ids) {
        const result = await remove({ id });
        if (!result.ok) kept ??= `private session kept: ${result.reason}`;
      }
      return kept ?? "private session erased: nothing from it was recorded";
    },
  };
}
