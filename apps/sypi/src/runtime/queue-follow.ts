import { privateRuntimeQueue } from "../../../../packages/client/src/remote-profile-peer/queue-wire.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";

import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import type { RuntimeEntry } from "./adapter.ts";
import { record } from "./connect-shared.ts";
import type { QueueSource } from "./queue.ts";

/**
 * The queue carries the children: follow it so a child's progress and the queued messages arrive
 * without a resync. A runtime without queue following keeps the readback-on-resync behaviour.
 */
export async function followQueue(
  request: (method: string, params: ControlObject) => Promise<unknown>,
  first: RuntimeClientSnapshot["queue"],
  queued: QueueSource,
): Promise<void> {
  try {
    let queue = first;
    for (let tries = 0; queue !== undefined && tries < 2; tries++) {
      const followed = record(
        await request("client.queue.follow", { epoch: queue.epoch, cursor: queue.cursor }),
      );
      if (followed?.["status"] !== "resync-required") return;
      const next = record(followed["snapshot"]);
      queued.follow(privateRuntimeQueue(next));
      queue = next as typeof queue;
    }
  } catch {
    // Following is an optimisation over the resync path.
  }
}

/** Reads one child's own entries through the runtime. */
export const childEntries =
  (request: (method: string, params: ControlObject) => Promise<unknown>) =>
  async (childRunId: string): Promise<readonly RuntimeEntry[] | undefined> => {
    const entries = record(await request("client.child.entries", { childRunId }))?.["entries"];
    return Array.isArray(entries) ? (entries as RuntimeEntry[]) : undefined;
  };
