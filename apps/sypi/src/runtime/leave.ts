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
  readonly peer: Pick<RemoteProfilePeer, "openWorkspace" | "stopSession" | "mutateQueue">;
  readonly request: (method: string, params: ControlObject) => Promise<unknown>;
  readonly clientId: string;
  /** The run of the session on screen, if one is active. */
  readonly shown: () => ReturnType<typeof activeRunTarget>;
}

type Queue = ReturnType<typeof privateRuntimeQueue>;

/**
 * Quitting a window on someone else's runtime: it asks about and stops only the work this window
 * sent, never a run of someone else's that it shows, and it remembers the choice on this side.
 */
function guestQuit(deps: WindowWork, exit: ExitPeer, choice: QuitChoiceStore): QuitSource {
  const { peer, shown } = deps;
  const sent = async (): Promise<Queue["rows"]> => {
    const queue = privateRuntimeQueue(await deps.request("client.queue.snapshot", {}));
    return queue.rows.filter(
      (row) =>
        row.scope.clientId === deps.clientId && (row.state === "queued" || row.state === "running"),
    );
  };
  const stopOwn = async (): Promise<void> => {
    const rows = await sent();
    const running = rows.filter((row) => row.state === "running");
    // The runtime names the run that is live now; the screen may still show an earlier step of it.
    const target = [(await peer.openWorkspace()).activeStop, shown()].find((run) =>
      running.some((row) => row.scope.identity.sessionId === run?.identity.sessionId),
    );
    const elsewhere = (row: Queue["rows"][number]): boolean =>
      row.scope.identity.sessionId !== target?.identity.sessionId;
    if (running.some(elsewhere))
      throw new Error("a task you started runs in another session; open it and stop it there");
    // The stop holds back what waits in its own session; anywhere else it would start next.
    for (const row of rows)
      if (row.state === "queued" && elsewhere(row)) await peer.mutateQueue?.("remove", row);
    if (target !== undefined)
      await peer.stopSession(target.identity, target.submissionId, target.execution);
  };
  return {
    async state() {
      const active = (await sent()).length > 0;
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
