import type { ExitPeer } from "../../../../packages/client/src/exit-peer.ts";

/** What the runtime remembers about quitting while work is running. */
export type QuitChoice = "continue" | "stop" | null;

/**
 * Whether work would be left behind, the choice remembered for it, and the quit itself. The
 * calls reject with the runtime's reason.
 */
export interface QuitSource {
  /** `approvalWaitMinutes`: how long a run waiting on an approval outlives this client (0: for ever); null when none waits. */
  state(): Promise<{
    readonly active: boolean;
    readonly choice: QuitChoice;
    readonly approvalWaitMinutes: number | null;
  }>;
  remember(choice: QuitChoice): Promise<void>;
  /** Tell the runtime what to do with the work before this client goes: keep it or stop it. */
  quit(behavior: Exclude<QuitChoice, null>): Promise<void>;
}

export const peerQuit = (peer: ExitPeer): QuitSource => ({
  state: () => peer.state(),
  remember: (choice) => peer.remember(choice),
  quit: (behavior) => peer.quit(behavior),
});

/** A client with no runtime of its own (the fixture): nothing outlives it, nothing is remembered. */
export function noWorkQuit(): QuitSource {
  let choice: QuitChoice = null;
  return {
    state: () => Promise.resolve({ active: false, choice, approvalWaitMinutes: null }),
    remember: (next) => {
      choice = next;
      return Promise.resolve();
    },
    quit: () => Promise.resolve(),
  };
}
