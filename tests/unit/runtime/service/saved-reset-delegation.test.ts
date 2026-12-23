import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type * as RouterModule from "../../../../packages/runtime/src/service/application/dispatch/router.ts";
import { REFUSED, RESET, seam } from "../../../helpers/reset-probe.ts";
import { resetHarness } from "../../../helpers/reset-reentry.ts";

vi.mock("../../../../packages/runtime/src/service/application/dispatch/router.ts", async (load) =>
  (await import("../../../helpers/reset-probe.ts")).probedRouter(await load<typeof RouterModule>()),
);

const start = resetHarness();

it("a package delegation cannot spend a saved reset, on submit or when cancelled while queued", async () => {
  let release!: () => void;
  const run = await start({
    first: { gate: new Promise<void>((resolve) => (release = resolve)) },
    role: true,
  });
  // The first turn captures the admitted configuration; the second is held open by the gate.
  await run.submit("warm-up");
  await eventually(() => expect(run.scope()).toBeDefined());
  const busy = run.submit("busy");
  await eventually(() => expect([...run.ctx.activeTurns.keys()]).toEqual(["busy"]));
  const scope = run.scope() as ControlObject;
  let delegate!: (...args: unknown[]) => Promise<{ completed: boolean }>;
  vi.spyOn(run.dispatcher, "invoke").mockImplementation(((...args: unknown[]) => {
    delegate = args[4] as typeof delegate;
    return {
      operationId: "op",
      invocationId: "inv",
      status: "admitted",
      package: { origin: "fixture", id: "route" },
      completed: Promise.resolve({ status: "failed", reason: "probe only" }),
    };
  }) as never);
  expect(
    await run.call("client.command.invoke", {
      attachmentId: "attachment",
      command: { registrationId: "registration", expectedRevision: "1" },
      submissionId: "command-1",
      profileId: run.profileId,
      expectedConfigRevision: scope["configRevision"] as string,
      arguments: {},
    }),
  ).toMatchObject({ kind: "response", result: {} });

  // The person queues a message behind the busy turn: their own submit and remove may spend.
  await run.submit("queued-by-person");
  const own = [...run.ctx.queue.values()].find(
    ({ receipt }) => receipt.scope.submissionId === "queued-by-person",
  );
  expect(own).toBeDefined();
  await run.call("client.queue.remove", {
    scope: own?.receipt.scope as never,
    expectedVersion: own?.receipt.version as never,
  });

  // The delegation queues behind the same turn; aborting it cancels through queue.remove.
  const abort = new AbortController();
  const pending = delegate(
    { roleId: "review", task: "look" },
    abort.signal,
    { package: { origin: "fixture", id: "route" }, profileId: run.profileId },
    "contribution",
  );
  await eventually(() =>
    expect(
      [...run.ctx.queue.values()].some(
        ({ receipt }) =>
          !["warm-up", "busy", "queued-by-person"].includes(receipt.scope.submissionId),
      ),
    ).toBe(true),
  );
  abort.abort();
  expect(await pending).toMatchObject({ completed: false });
  release();
  await busy;

  // Each window's own probe spends; the delegation's re-entry on that same window is refused.
  const submits = seam.probes.filter((probe) => probe.method === "client.session.submit");
  const reentered = submits.filter((probe) => probe.reentry === true);
  expect(reentered).toHaveLength(1);
  expect(submits.filter((probe) => probe.reentry === undefined)).toHaveLength(submits.length - 1);
  expect(reentered[0]?.connectionId).toBe(submits[0]?.connectionId);
  expect(submits[0]?.reply).toMatchObject(RESET);
  expect(reentered[0]?.reply).toMatchObject(REFUSED);

  const removes = seam.probes.filter((probe) => probe.method === "client.queue.remove");
  expect(removes.map((probe) => probe.reentry)).toEqual([undefined, true]);
  expect(removes[1]?.connectionId).toBe(removes[0]?.connectionId);
  expect(removes[0]?.reply).toMatchObject(RESET);
  expect(removes[1]?.reply).toMatchObject(REFUSED);
});
