import { expect, it, vi } from "vitest";
import { openWakeViews } from "../../../../packages/runtime/src/wake/views.ts";

const invoked: { profileId: string; registrationId: string }[] = [];
let attaches = 0;
// The views under test are real; only the wire to the runtime is replaced.
vi.mock("../../../../packages/client/src/plugin-client.ts", () => ({
  createPluginClient: () => ({
    subscribeContributions: async (
      _params: unknown,
      listener: (replacement: unknown) => void,
    ): Promise<() => Promise<void>> => {
      attaches++;
      listener({
        snapshot: {
          configRevision: "c1",
          deliveries: [],
          records: [
            {
              state: "eligible",
              registrationId: "r1",
              revision: "v1",
              package: { id: "scheduler", origin: "catalog" },
              descriptor: { kind: "command", name: "schedule" },
            },
          ],
        },
      });
      return async () => {};
    },
    invokePluginCommand: async (params: {
      profileId: string;
      command: { registrationId: string };
    }) => {
      invoked.push({ profileId: params.profileId, registrationId: params.command.registrationId });
      return {};
    },
  }),
}));

function session() {
  const state = { profile: "a" };
  const ready = new Set<() => void>();
  return {
    state,
    session: {
      connection: { close: () => Promise.resolve() },
      identity: () => ({ runtimeId: "r", historyId: "h", sessionId: "s" }),
      profileId: () => state.profile,
      onReady: (listener: () => void) => {
        ready.add(listener);
        return () => void ready.delete(listener);
      },
    } as never,
  };
}

it("runs a wake only in the profile and for the origin that registered it", async () => {
  invoked.length = 0;
  const fake = session();
  const views = await openWakeViews(fake.session);
  const wake = { profileId: "a", origin: "catalog" };

  await views.run("scheduler", "schedule", "go", wake);
  expect(invoked).toEqual([{ profileId: "a", registrationId: "r1" }]);

  // Another origin's package of the same id and command is never run for this wake.
  await expect(
    views.run("scheduler", "schedule", "go", { profileId: "a", origin: "other" }),
  ).rejects.toThrow(/does not offer/u);
  expect(invoked).toHaveLength(1);

  // The profile switches between the due time and the invoke: the retry re-attaches under B
  // and must not run the A wake there.
  fake.state.profile = "b";
  const before = attaches;
  await expect(views.run("scheduler", "schedule", "go", wake)).rejects.toThrow(
    /not the open profile/u,
  );
  expect(attaches).toBeGreaterThan(before);
  expect(invoked).toHaveLength(1);
  await views.close();
});
