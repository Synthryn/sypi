import type { McpConfig } from "../../config/domains/mcp.ts";
import type { McpSignIn, McpSource } from "../../runtime/mcp.ts";
import { createStore, type Store } from "../../state/create-store.ts";

/** One OAuth sign-in on screen: what it asks, the address to open, and where it stands. */
export interface SignInState {
  readonly serverId: string;
  /** Absent while the runtime is still discovering the authorization server. */
  readonly signIn: McpSignIn | undefined;
  readonly code: string;
  readonly copied: boolean;
  readonly phase: "waiting" | "exchanging";
  readonly error: string | undefined;
}

export interface SignIn {
  readonly state: Store<SignInState | undefined>;
  start(serverId: string): Promise<void>;
  setCode(code: string): void;
  markCopied(): void;
  /** Complete with the pasted code. */
  finish(): Promise<void>;
  cancel(): Promise<void>;
  /** Stop waiting without telling the runtime (the panel is going away). */
  dispose(): void;
}

/**
 * The sign-in panel's logic. With a loopback listener the runtime finishes by itself and this only
 * polls; without one (SSH, no local browser) the person pastes what the browser ended on.
 */
export function createSignIn(deps: {
  readonly source: McpSource;
  readonly config: () => McpConfig;
  /** A sign-in ended (done or cancelled): the list must be read again. */
  readonly changed: () => Promise<void>;
}): SignIn {
  const state = createStore<SignInState | undefined>(undefined);
  let run = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const patch = (next: Partial<SignInState>): void =>
    state.set((s) => (s === undefined ? s : { ...s, ...next }));
  const stop = (): void => {
    run += 1;
    clearTimeout(timer);
  };
  const close = async (): Promise<void> => {
    stop();
    state.set(undefined);
    await deps.changed();
  };
  const check = async (serverId: string, mine: number): Promise<void> => {
    let status: Awaited<ReturnType<McpSource["signInStatus"]>>;
    try {
      status = await deps.source.signInStatus(serverId);
    } catch {
      // A failed question is asked again on the next tick.
      if (mine === run) poll(serverId, mine);
      return;
    }
    if (mine !== run) return;
    if (status.pending?.phase === "failed") return patch({ error: status.pending.error });
    if (status.pending === undefined)
      return status.state === "signed-in" ? close() : patch({ error: "the sign-in expired" });
    patch({ phase: status.pending.phase, error: undefined });
    poll(serverId, mine);
  };
  const poll = (serverId: string, mine: number): void => {
    timer = setTimeout(() => void check(serverId, mine), deps.config().signInPollMs);
  };
  return {
    state,
    async start(serverId) {
      stop();
      const mine = run;
      state.set({
        serverId,
        signIn: undefined,
        code: "",
        copied: false,
        phase: "waiting",
        error: undefined,
      });
      const begun = await deps.source.beginSignIn(serverId);
      if (mine !== run) return;
      if (!begun.ok) return patch({ error: begun.reason });
      patch({ signIn: begun.signIn });
      if (begun.signIn.callbackListening) poll(serverId, mine);
    },
    setCode: (code) => patch({ code }),
    markCopied: () => patch({ copied: true }),
    async finish() {
      const current = state.get();
      if (current === undefined || current.code.trim() === "") return;
      patch({ phase: "exchanging", error: undefined });
      const result = await deps.source.finishSignIn(current.serverId, current.code);
      if (result.ok) await close();
      else patch({ phase: "waiting", error: result.reason });
    },
    async cancel() {
      const current = state.get();
      stop();
      state.set(undefined);
      if (current !== undefined) await deps.source.cancelSignIn(current.serverId);
      await deps.changed();
    },
    dispose() {
      stop();
      state.set(undefined);
    },
  };
}
