import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createExitPeer, type ExitPeer } from "../../../../packages/client/src/exit-peer.ts";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import { record } from "./connect-shared.ts";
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

type Request = (method: string, params: ControlObject) => Promise<unknown>;

/** What this window has going there: what it sent, and what that started. */
interface Work {
  readonly turns: boolean;
  /** Commands and agents that go on without a turn. */
  readonly background: boolean;
  readonly approvalWaitMinutes: number | null;
}

function parseWork(value: unknown): Work {
  const work = record(value);
  const minutes = work?.["approvalWaitMinutes"];
  if (
    typeof work?.["turns"] !== "boolean" ||
    typeof work["background"] !== "boolean" ||
    (minutes !== null && typeof minutes !== "number")
  )
    throw new Error("the runtime did not say what this window has running");
  return { turns: work["turns"], background: work["background"], approvalWaitMinutes: minutes };
}

/**
 * Quitting a window on someone else's runtime: it asks about and stops only the work this window
 * sent or caused, never a run of someone else's that it shows, and it remembers the choice on this side.
 */
function guestQuit(
  request: Request,
  exit: ExitPeer,
  choice: QuitChoiceStore,
): QuitSource & { readonly work: () => Promise<Work> } {
  const work = async (): Promise<Work> => {
    try {
      return parseWork(await request("client.window.work", {}));
    } catch (error) {
      if (!methodMissing(error)) throw error;
      // An older runtime cannot tell whose work it is, so any of it is asked about.
      const { active, approvalWaitMinutes } = await exit.state();
      return { turns: active, background: false, approvalWaitMinutes };
    }
  };
  const stopOwn = async (): Promise<void> => {
    try {
      await request("client.window.stop", {});
    } catch (error) {
      if (!methodMissing(error)) throw error;
      throw new Error(
        "this runtime is from an older SyPi and cannot stop your work alone; stop it in its session, or keep it running",
        { cause: error },
      );
    }
  };
  return {
    work,
    async state() {
      const { turns, background, approvalWaitMinutes } = await work();
      return { active: turns || background, choice: choice.read(), approvalWaitMinutes };
    },
    remember: async (next) => choice.write(next),
    quit: (behavior) => (behavior === "stop" ? stopOwn() : exit.quit("continue")),
  };
}

/**
 * How a window leaves its runtime: quitting, moving to another folder and closing. A `guest` never
 * asks the runtime to go, since it is someone else's.
 */
export function leavingRuntime(deps: {
  readonly connection: PrivateLocalConnection;
  readonly request: Request;
  readonly guest: QuitChoiceStore | undefined;
  /** Stops everything that listens on the connection. */
  readonly release: () => Promise<void>;
}) {
  const { connection, guest, release } = deps;
  const peer = createExitPeer(connection);
  const theirs = guest === undefined ? undefined : guestQuit(deps.request, peer, guest);
  const exit: QuitSource = theirs ?? peerQuit(peer);
  const busy = async (): Promise<string | undefined> => {
    // What goes on in the background is still this window's after a change of folder there.
    if (theirs !== undefined)
      return (await theirs.work()).turns ? "a run is active or queued" : undefined;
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
