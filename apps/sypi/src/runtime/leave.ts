import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createExitPeer, type ExitPeer } from "../../../../packages/client/src/exit-peer.ts";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { privateRuntimeQueue } from "../../../../packages/client/src/remote-profile-peer/queue-wire.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import { failure, type ControlResult } from "./control.ts";
import { peerQuit, type QuitChoice, type QuitSource } from "./quit.ts";
import type { activeRunTarget } from "./stop-run.ts";

/** Where a window on someone else's runtime (`--connect`) keeps its remembered quit choice. */
export interface QuitChoiceStore {
  read(): QuitChoice;
  write(choice: QuitChoice): void;
}

const MAX_CHOICE_BYTES = 256;

/** The choice in this client's own home; an unreadable file asks again. */
export function homeQuitChoice(home: string): QuitChoiceStore {
  // Its own private folder: the home itself may have been made by hand with wider permissions.
  const file = join(home, "connect", "quit.json");
  return {
    read() {
      try {
        const value = readPrivateJson(file, MAX_CHOICE_BYTES);
        return value === "continue" || value === "stop" ? value : null;
      } catch {
        return null;
      }
    },
    write(choice) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writePrivateJsonAtomic(file, choice, MAX_CHOICE_BYTES);
    },
  };
}

/** What tells this window's own work from everyone else's. */
interface WindowWork {
  readonly peer: Pick<
    RemoteProfilePeer,
    "openWorkspace" | "stopSession" | "stopAndContinue" | "mutateQueue"
  >;
  readonly request: (method: string, params: ControlObject) => Promise<unknown>;
  readonly clientId: string;
  /** The run of the session on screen, if one is active. */
  readonly shown: () => ReturnType<typeof activeRunTarget>;
}

type Row = ReturnType<typeof privateRuntimeQueue>["rows"][number];

/**
 * Quitting a window on someone else's runtime: it asks about and stops only the work this window
 * sent or caused, never a run of someone else's that it shows, and it remembers the choice on this side.
 */
function guestQuit(deps: WindowWork, exit: ExitPeer, choice: QuitChoiceStore): QuitSource {
  const { peer, shown } = deps;
  // What its agents and commands started by themselves is its own too.
  const mine = (row: Row): boolean => (row.startedFor ?? row.scope.clientId) === deps.clientId;
  const live = async (): Promise<readonly Row[]> =>
    privateRuntimeQueue(await deps.request("client.queue.snapshot", {})).rows.filter(
      (row) => row.state === "queued" || row.state === "running",
    );
  const stopOwn = async (): Promise<void> => {
    const rows = await live();
    const running = rows.filter((row) => mine(row) && row.state === "running");
    // The runtime names the run that is live now; the screen may still show an earlier step of it.
    const target = [(await peer.openWorkspace()).activeStop, shown()].find((run) =>
      running.some((row) => row.scope.identity.sessionId === run?.identity.sessionId),
    );
    const here = (row: Row): boolean => row.scope.identity.sessionId === target?.identity.sessionId;
    if (!running.every(here))
      throw new Error("a task you started runs in another session; open it and stop it there");
    // Before the stop, or the next one would start; one left behind keeps the runtime busy for its owner.
    for (const row of rows)
      if (mine(row) && row.state === "queued") await peer.mutateQueue?.("remove", row);
    if (target === undefined) return;
    // A stop holds what waits behind it in the session; what someone else sent there goes on.
    const others = rows.some(
      (row) => !mine(row) && row.state === "queued" && row.held !== true && here(row),
    );
    const at = [target.identity, target.submissionId, target.execution] as const;
    if (others && peer.stopAndContinue !== undefined) await peer.stopAndContinue(...at);
    else await peer.stopSession(...at);
  };
  return {
    async state() {
      const active = (await live()).some(mine);
      return {
        active,
        choice: choice.read(),
        approvalWaitMinutes: active ? (await exit.state()).approvalWaitMinutes : null,
      };
    },
    remember: async (next) => choice.write(next),
    quit: (behavior) => (behavior === "stop" ? stopOwn() : exit.quit("continue")),
  };
}

/**
 * How a window leaves its runtime: quitting, moving to another folder and closing. A `guest` never
 * asks the runtime to go, since it is someone else's.
 */
export function leavingRuntime(
  deps: WindowWork & {
    readonly connection: PrivateLocalConnection;
    readonly guest: QuitChoiceStore | undefined;
    /** Stops everything that listens on the connection. */
    readonly release: () => Promise<void>;
  },
) {
  const { connection, guest, release } = deps;
  const peer = createExitPeer(connection);
  const exit = guest === undefined ? peerQuit(peer) : guestQuit(deps, peer, guest);
  const busy = async (): Promise<string | undefined> => {
    if (guest !== undefined)
      return (await exit.state()).active ? "a run is active or queued" : undefined;
    const retired = await peer.retire();
    return retired.status === "busy" ? retired.reason : undefined;
  };
  return {
    exit,
    async detach(): Promise<ControlResult> {
      try {
        const reason = await busy();
        if (reason !== undefined) return { ok: false, reason };
        await release();
        await connection.close();
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    close: () => {
      void release();
      return connection.close();
    },
  };
}
