import {
  parseSubscriptionPauses,
  type SubscriptionPauseView,
} from "../../../../packages/protocol/src/subscription-pause.ts";
import type { ClientStore } from "../state/client-store.ts";
import { createStore, type Store } from "../state/create-store.ts";
import { postNotice } from "../state/notice.ts";
import { failure, methodMissing, type ControlResult } from "./control.ts";

/** The accounts the runtime currently holds back, and the two things a person can do about it. */
export interface SubscriptionSource {
  readonly pauses: Store<readonly SubscriptionPauseView[]>;
  /** Let the waiting requests go before the reset. */
  resume(key: string): Promise<ControlResult>;
  /** Fail the waiting requests instead of waiting for the reset. */
  cancel(key: string): Promise<ControlResult>;
}

export type SubscriptionCall = (
  method: "client.subscription.resume" | "client.subscription.cancel",
  params: { readonly key: string },
) => Promise<ControlResult>;

const NOT_CONNECTED: ControlResult = { ok: false, reason: "no runtime is connected" };

/** Without `call` (the fixture) nothing can be paused, so resume and cancel have nothing to act on. */
export function createSubscriptionSource(call?: SubscriptionCall): SubscriptionSource {
  return {
    pauses: createStore<readonly SubscriptionPauseView[]>([]),
    resume: (key) =>
      call?.("client.subscription.resume", { key }) ?? Promise.resolve(NOT_CONNECTED),
    cancel: (key) =>
      call?.("client.subscription.cancel", { key }) ?? Promise.resolve(NOT_CONNECTED),
  };
}

/** Reads the pauses the runtime already holds. */
export async function loadPauses(
  source: SubscriptionSource,
  read: () => Promise<unknown>,
  client: ClientStore,
): Promise<void> {
  try {
    const state = await read();
    const pauses = parseSubscriptionPauses(
      typeof state === "object" && state !== null
        ? (state as Record<string, unknown>)["pauses"]
        : undefined,
    );
    if (pauses !== undefined) source.pauses.set(pauses);
  } catch (error) {
    // A runtime without subscription support pauses nothing; any other failure is told.
    if (!methodMissing(error))
      postNotice(client, `Could not read paused accounts: ${failure(error).reason}`);
  }
}
