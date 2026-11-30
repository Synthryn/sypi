import type { RuntimeControl } from "../../runtime/control.ts";

/** What puts the session's reasoning effort back once the prompt that used a one-prompt effort is admitted. */
export interface EffortOnce {
  /** Replaces any earlier undo only when none is waiting: the first one knows the real starting point. */
  arm(undo: () => Promise<unknown>): void;
  /** A session-wide choice supersedes the one-prompt one. */
  disarm(): void;
  /** Runs and forgets the waiting undo. */
  restore(): Promise<void>;
  readonly armed: () => boolean;
}

export function createEffortOnce(): EffortOnce {
  let waiting: (() => Promise<unknown>) | undefined;
  return {
    arm(undo) {
      waiting ??= undo;
    },
    disarm() {
      waiting = undefined;
    },
    async restore() {
      const undo = waiting;
      waiting = undefined;
      await undo?.();
    },
    armed: () => waiting !== undefined,
  };
}

/** The control whose next admitted prompt ends a one-prompt effort. */
export function withEffortOnce(control: RuntimeControl, once: EffortOnce): RuntimeControl {
  const send: RuntimeControl["send"] = async (...args) => {
    const result = await control.send(...args);
    if (result.ok) await once.restore();
    return result;
  };
  return new Proxy(control, {
    get: (target, key) => (key === "send" ? send : Reflect.get(target, key)),
  });
}
