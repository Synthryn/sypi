import { randomUUID } from "node:crypto";
import type { PrivateLocalConnection } from "../../../client/src/local-connection.ts";
import { createPluginClient } from "../../../client/src/plugin-client.ts";
import { portableContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import type {
  PublicIdentity,
  PublicResult,
} from "../../../protocol/src/public-session-contract.ts";
import type { WakeViews } from "./host.ts";

/** The runtime's own, client-less connection and the session and profile it currently serves. */
export interface WakeSession {
  readonly connection: PrivateLocalConnection;
  identity(): PublicIdentity;
  profileId(): string;
  /** Calls `listener` each time the runtime's packages become ready to serve a client after this call; returns a stop. */
  onReady(listener: () => void): () => void;
}

/**
 * The registry and published views of the current session, read the way any client reads them
 * (subscribe, then a snapshot), and the package commands run the way a person's command runs.
 */
export async function openWakeViews(
  session: WakeSession,
): Promise<WakeViews & { close(): Promise<void> }> {
  const client = createPluginClient(session.connection, portableContributionMode);
  type Replacement = PublicResult<"client.contributions.snapshot">;
  let attachmentId = randomUUID();
  let current: Replacement | undefined;
  let generation = 0;
  let closed = false;
  let attachedProfile = session.profileId();
  let unsubscribe: (() => Promise<void>) | undefined;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };

  const attach = async (): Promise<void> => {
    const mine = ++generation;
    await unsubscribe?.().catch(() => undefined);
    unsubscribe = undefined;
    attachmentId = randomUUID();
    const stop = await client.subscribeContributions(
      { attachmentId, identity: session.identity(), afterCursor: "0" },
      (replacement) => {
        if (mine !== generation) return;
        current = replacement;
        // The profile the runtime serves as the snapshot arrives, not as it was asked for.
        attachedProfile = session.profileId();
        changed();
      },
      // The runtime asked for a repair, or a frame did not parse: read it all again.
      () => {
        if (mine === generation) void attachQuietly();
      },
    );
    if (mine === generation && !closed) unsubscribe = stop;
    else await stop().catch(() => undefined);
  };
  /** A refusal (packages still loading) is not retried on a timer: the next ready event attaches again. */
  const attachQuietly = (): Promise<void> => attach().catch(() => undefined);
  const stopReady = session.onReady(() => void attachQuietly());
  await attachQuietly();

  const invoke = async (
    packageId: string,
    name: string,
    text: string,
    expected: { profileId: string; origin: string },
  ): Promise<void> => {
    // A wake runs only in the profile (and for the package origin) that registered it.
    if (attachedProfile !== expected.profileId || session.profileId() !== expected.profileId)
      throw new Error(`profile ${expected.profileId} is not the open profile`);
    const record = current?.snapshot.records.find(
      (candidate) =>
        candidate.state === "eligible" &&
        candidate.descriptor.kind === "command" &&
        candidate.package.id === packageId &&
        (expected.origin === "" || candidate.package.origin === expected.origin) &&
        candidate.descriptor.name === name,
    );
    if (record === undefined || current === undefined)
      throw new Error(`the ${packageId} package does not offer ${name}`);
    await client.invokePluginCommand({
      attachmentId,
      command: { registrationId: record.registrationId, expectedRevision: record.revision },
      profileId: expected.profileId,
      expectedConfigRevision: current.snapshot.configRevision,
      submissionId: randomUUID(),
      arguments: { text },
    });
  };

  return {
    records: () => current?.snapshot.records ?? [],
    deliveries: () => current?.snapshot.deliveries ?? [],
    profileId: () => attachedProfile,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async run(packageId, name, text, expected) {
      try {
        await invoke(packageId, name, text, expected);
      } catch {
        // A configuration or session that moved since the last read: read again, ask once more
        // (invoke checks the profile again, so a switch is never retried under the new profile).
        await attachQuietly();
        await invoke(packageId, name, text, expected);
      }
    },
    async close() {
      closed = true;
      generation++;
      stopReady();
      listeners.clear();
      await unsubscribe?.().catch(() => undefined);
      await session.connection.close();
    },
  };
}
