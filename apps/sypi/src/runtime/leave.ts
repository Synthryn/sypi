import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createExitPeer, type ExitPeer } from "../../../../packages/client/src/exit-peer.ts";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import { privateRuntimeQueue } from "../../../../packages/client/src/remote-profile-peer/queue-wire.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import { failure, methodMissing, type ControlResult } from "./control.ts";
import { peerQuit, type QuitChoice, type QuitSource } from "./quit.ts";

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
  readonly request: (method: string, params: ControlObject) => Promise<unknown>;
  readonly clientId: string;
}

type Row = ReturnType<typeof privateRuntimeQueue>["rows"][number];

/**
 * Quitting a window on someone else's runtime: it asks about and stops only the work this window
 * sent or caused, never a run of someone else's that it shows, and it remembers the choice on this side.
 */
function guestQuit(deps: WindowWork, exit: ExitPeer, choice: QuitChoiceStore): QuitSource {
  // What its agents and commands started by themselves is its own too.
  const mine = (row: Row): boolean => (row.startedFor ?? row.scope.clientId) === deps.clientId;
  const live = async (): Promise<readonly Row[]> =>
    privateRuntimeQueue(await deps.request("client.queue.snapshot", {})).rows.filter(
      (row) => row.state === "queued" || row.state === "running",
    );
  const stopOwn = async (): Promise<void> => {
    try {
      await deps.request("client.window.stop", {});
    } catch (error) {
      if (!methodMissing(error)) throw error;
      throw new Error(
        "this runtime is from an older SyPi and cannot stop your work alone; stop it in its session, or keep it running",
        { cause: error },
      );
    }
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
