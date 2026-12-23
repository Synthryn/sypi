import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type * as RouterModule from "../../../../packages/runtime/src/service/application/dispatch/router.ts";
import { REFUSED, RESET, seam } from "../../../helpers/reset-probe.ts";
import { resetHarness } from "../../../helpers/reset-reentry.ts";

vi.mock("../../../../packages/runtime/src/service/application/dispatch/router.ts", async (load) =>
  (await import("../../../helpers/reset-probe.ts")).probedRouter(await load<typeof RouterModule>()),
);

const start = resetHarness();
const outcomeOf = (probe: (typeof seam.probes)[number] | undefined) => probe?.reply;

it("a model-fallback resubmit on the person's window cannot spend a saved reset", async () => {
  const run = await start({ first: { status: 429 } });
  const terminals = new Promise<void>((resolve) => {
    let seen = 0;
    run.client.onFrame((frame) => {
      const parsed = parseRpcEnvelope(frame);
      if (
        parsed.kind === "notification" &&
        parsed.method === "runtime.session.terminal" &&
        ++seen === 2
      )
        resolve();
    });
  });
  expect(await run.submit("say-1")).toMatchObject({
    kind: "response",
    result: { status: "admitted" },
  });
  await terminals;
  const submits = seam.probes.filter((probe) => probe.method === "client.session.submit");
  expect(submits[1]?.connectionId).toBe(submits[0]?.connectionId);
  expect(outcomeOf(submits[0])).toMatchObject(RESET);
  expect(outcomeOf(submits[1])).toMatchObject(REFUSED);
  expect(submits.map((probe) => probe.reentry)).toEqual([undefined, true]);
});

it("package command callbacks cannot spend a saved reset, even when they cancel a queued turn", async () => {
  let release!: () => void;
  const run = await start({ first: { gate: new Promise<void>((resolve) => (release = resolve)) } });
  // The helper answers the first primary request and holds the second: a warm-up turn captures
  // the admitted configuration, then "busy" stays active so later submissions really queue.
  await run.submit("warm-up");
  await eventually(() => expect(run.scope()).toBeDefined());
  const busy = run.submit("busy");
  await eventually(() => expect([...run.ctx.activeTurns.keys()]).toEqual(["busy"]));
  const scope = run.scope() as ControlObject;
  let packageSubmit!: (...args: unknown[]) => Promise<string>;
  vi.spyOn(run.dispatcher, "invoke").mockImplementation(((...args: unknown[]) => {
    packageSubmit = args[3] as typeof packageSubmit;
    return {
      operationId: "op",
      invocationId: "inv",
      status: "admitted",
      package: { origin: "fixture", id: "route" },
      completed: Promise.resolve({ status: "failed", reason: "probe only" }),
    };
  }) as never);
  const invoked = await run.call("client.command.invoke", {
    attachmentId: "attachment",
    command: { registrationId: "registration", expectedRevision: "1" },
    submissionId: "command-1",
    profileId: run.profileId,
    expectedConfigRevision: scope["configRevision"] as string,
    arguments: {},
  });
  expect(invoked, JSON.stringify(invoked)).toMatchObject({ kind: "response", result: {} });

  // The person queues a message behind the busy turn and removes it: their own call may spend.
  await run.submit("queued-by-person");
  const own = [...run.ctx.queue.values()].find(
    ({ receipt }) => receipt.scope.submissionId === "queued-by-person",
  );
  expect(own).toBeDefined();
  expect(
    await run.call("client.queue.remove", {
      scope: own?.receipt.scope as never,
      expectedVersion: own?.receipt.version as never,
    }),
  ).toMatchObject({ kind: "response" });

  // The package's model submission queues behind the same turn; aborting it cancels through queue.remove.
  const abort = new AbortController();
  const pending = packageSubmit(
    "hello",
    abort.signal,
    { package: { origin: "fixture", id: "route" }, profileId: run.profileId },
    {
      operationId: "op",
      profileId: run.profileId,
      runId: "run",
      generation: "generation",
      configRevision: scope["configRevision"],
    },
    undefined,
  );
  const settled = pending.catch((error: unknown) => error);
  await eventually(() =>
    expect(
      [...run.ctx.queue.values()].some(
        ({ receipt }) =>
          !["warm-up", "busy", "queued-by-person"].includes(receipt.scope.submissionId),
      ),
    ).toBe(true),
  );
  abort.abort();
  expect(String(await settled)).toContain("did not complete");
  release();
  await busy;

  const removes = seam.probes.filter((probe) => probe.method === "client.queue.remove");
  expect(removes[1]?.connectionId).toBe(removes[0]?.connectionId);
  expect(outcomeOf(removes[0])).toMatchObject(RESET);
  expect(outcomeOf(removes[1])).toMatchObject(REFUSED);
  expect(removes.map((probe) => probe.reentry)).toEqual([undefined, true]);

  // Warm-up, busy and queued-by-person come from the person; the package's own model submission
  // re-enters on the same window they submitted from.
  const submits = seam.probes.filter((probe) => probe.method === "client.session.submit");
  expect(submits.map((probe) => probe.reentry)).toEqual([undefined, undefined, undefined, true]);
  expect(submits[3]?.connectionId).toBe(submits[0]?.connectionId);
  expect(outcomeOf(submits[0])).toMatchObject(RESET);
  expect(outcomeOf(submits[3])).toMatchObject(REFUSED);
});
