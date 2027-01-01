import { afterEach, expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type * as RouterModule from "../../../../packages/runtime/src/service/application/dispatch/router.ts";
import { controlValue } from "../../../../packages/client/src/remote-profile-peer/wire.ts";
import {
  type Approval,
  MARKER,
  record,
  shownApproval,
  startEditRun,
} from "../../../helpers/approval-scope.ts";
import { object, result, notification } from "../../../helpers/service-provider-rpc.ts";

// The mock only captures the runtime context, so a test can mark a window as closing.
vi.mock("../../../../packages/runtime/src/service/application/dispatch/router.ts", async (load) =>
  (await import("../../../helpers/reset-probe.ts")).probedRouter(await load<typeof RouterModule>()),
);

type Run = Awaited<ReturnType<typeof startEditRun>>;
let current: Run | undefined;
afterEach(async () => {
  await current?.close();
  current = undefined;
});
const start = async (): Promise<Run> => (current = await startEditRun());

const WAKE_DECIDE = (approval: Approval) =>
  encodeRpcRequest("client.approval.decide", "wake-decide", {
    approval: controlValue(approval),
    decision: "allow-once",
  });

it("TUI, headless and ACP user connections all get the approval with its arguments and can decide it", async () => {
  const run = await start();
  const windows = await Promise.all(["tui", "headless", "acp"].map(run.connect));
  for (const window of windows) await window.peer.openWorkspace();
  const pending = windows.map((window) =>
    notification(window.connection, "runtime.approval.pending"),
  );
  const [tui, , acp] = windows;
  if (!tui || !acp) throw new Error("three windows were connected");
  const submission = run.submit(tui);
  const notices = await Promise.all(pending);
  expect(notices).toHaveLength(3);
  for (const notice of notices) {
    expect(JSON.stringify(notice.params)).toContain(MARKER);
  }
  const approval = await shownApproval(acp);
  expect(JSON.stringify(approval)).toContain(MARKER);
  await acp.peer.decideApproval(approval, "allow-once");
  await submission;
  expect(run.file()).toBe(run.edited);
});

it("a wake connection gets no approval frame and cannot decide; a controlling window still can", async () => {
  const run = await start();
  const window = await run.connect("tui");
  await window.peer.openWorkspace();
  const wake = run.application.openWakeSession();
  const wakeFrames = record(wake.connection);
  const pending = notification(window.connection, "runtime.approval.pending");
  const submission = run.submit(window);
  await pending;
  const approval = await shownApproval(window);

  const whilePending = wakeFrames.join("");
  const refused = parseRpcEnvelope(await wake.connection.sendFrame(WAKE_DECIDE(approval)));
  expect(refused).toMatchObject({ error: { code: -32001 } });
  expect(JSON.stringify(refused)).toContain("client.approval.decide refused");
  expect(JSON.stringify(refused)).toContain("does not control the session");
  expect(run.file()).toBe(run.initial);

  await window.peer.decideApproval(approval, "allow-once");
  await submission;
  expect(run.file()).toBe(run.edited);
  expect(whilePending).not.toContain(MARKER);
  expect(whilePending).not.toContain("runtime.approval");
});

it("every decide method is refused for a connection that is not a controlling window", async () => {
  const run = await start();
  const wake = run.application.openWakeSession();
  for (const method of [
    "client.approval.decide",
    "client.approval.offers.get",
    "client.command.approval.offers.get",
    "client.mcp.approval.offers.get",
    "client.plugin.approval.offers.get",
    "client.approval.review",
    "client.command.approval.decide",
    "client.command.approval.session",
    "client.mcp.approval.decide",
    "client.plugin.approval.decide",
    "client.context.consent.decide",
  ]) {
    const refused = parseRpcEnvelope(
      await wake.connection.sendFrame(encodeRpcRequest(method, method, {})),
    );
    expect(refused).toMatchObject({ error: { code: -32001 } });
    expect(JSON.stringify(refused)).toContain(`${method} refused`);
  }
});

it("a user connection authenticated while the runtime is closing is told so when it tries to decide", async () => {
  const run = await start();
  if (!run.ctx) throw new Error("the router was not installed");
  run.ctx.closing = true;
  const late = await run.connect("late");
  const refused = await late.call("client.approval.decide", {});
  expect(refused).toMatchObject({ error: { code: -32001 } });
  expect(JSON.stringify(refused)).toContain("runtime is closing");
  run.ctx.closing = false;
});

it("an approval pending with no window attached waits for the next controlling window, which can decide it", async () => {
  const run = await start();
  const first = await run.connect("first");
  await first.peer.openWorkspace();
  const pending = notification(first.connection, "runtime.approval.pending");
  await run.send(first);
  await pending;
  await first.connection.close();
  await eventually(() => expect(run.ctx?.controllingUsers.size).toBe(0));

  const second = await run.connect("second");
  const reopened = await shownApproval(second);
  expect(JSON.stringify(reopened)).toContain(MARKER);
  const finished = notification(second.connection, "runtime.session.terminal");
  await second.peer.decideApproval(reopened, "allow-once");
  await finished;
  expect(run.file()).toBe(run.edited);
});

it("a non-controlling open gets no pendingApproval, a controller's open keeps it with its arguments untouched", async () => {
  const run = await start();
  const window = await run.connect("tui");
  await window.peer.openWorkspace();
  const wake = run.application.openWakeSession();
  const pending = notification(window.connection, "runtime.approval.pending");
  await run.send(window);
  await pending;

  const open = encodeRpcRequest("client.runtime.open", "open", {});
  const wakeOpen = object(result(parseRpcEnvelope(await wake.connection.sendFrame(open))));
  expect(wakeOpen["pendingApproval"]).toBeUndefined();
  expect(wakeOpen["profile"]).toBeDefined();
  const reply = await window.connection.sendFrame(open);
  const windowOpen = object(result(parseRpcEnvelope(reply)));
  expect(JSON.stringify(windowOpen["pendingApproval"])).toContain(MARKER);
  // The controller path returns the handler's reply as built: asking again yields the same bytes.
  expect(Buffer.from(await window.connection.sendFrame(open))).toEqual(Buffer.from(reply));
  const finished = notification(window.connection, "runtime.session.terminal");
  await window.peer.decideApproval(await shownApproval(window), "allow-once");
  await finished;
});

it("a snapshot notification sent to a non-controller lacks pendingApproval; a controller's keeps it", async () => {
  const run = await start();
  const window = await run.connect("tui");
  await window.peer.openWorkspace();
  const wake = run.application.openWakeSession();
  const wakeFrames = record(wake.connection);
  const pending = notification(window.connection, "runtime.approval.pending");
  await run.send(window);
  await pending;
  const snapshot = object(result(await window.call("client.runtime.open", {})));
  expect(JSON.stringify(snapshot["pendingApproval"])).toContain(MARKER);

  const controllerSeen = notification(window.connection, "runtime.session.stop.state");
  run.ctx?.fanout(encodeRpcNotification("runtime.session.stop.state", { snapshot }));
  expect(JSON.stringify((await controllerSeen).params)).toContain(MARKER);
  await eventually(() => expect(wakeFrames.join("")).toContain("runtime.session.stop.state"));
  expect(wakeFrames.join("")).not.toContain("pendingApproval");
  const finished = notification(window.connection, "runtime.session.terminal");
  await window.peer.decideApproval(await shownApproval(window), "allow-once");
  await finished;
});

it("a wake connection never receives the call's arguments in a queue snapshot, a profile-less snapshot notice or an offers reply", async () => {
  const run = await start();
  const window = await run.connect("tui");
  await window.peer.openWorkspace();
  const wake = run.application.openWakeSession();
  const wakeFrames = record(wake.connection);
  const windowFrames = record(window.connection);
  const pending = notification(window.connection, "runtime.approval.pending");
  await run.send(window);
  await pending;
  const approval = await shownApproval(window);

  // Queue snapshots: the waiting approval is listed, without its target's arguments.
  const queue = encodeRpcRequest("client.queue.snapshot", "queue", {});
  const wakeQueue = JSON.stringify(parseRpcEnvelope(await wake.connection.sendFrame(queue)));
  expect(wakeQueue).toContain(approval.approvalId);
  expect(wakeQueue).not.toContain(MARKER);
  expect(JSON.stringify(parseRpcEnvelope(await window.connection.sendFrame(queue)))).toContain(
    MARKER,
  );

  // A snapshot notice with no profile still loses its approval and its queue's arguments.
  const origin = object(result(await window.call("client.runtime.open", {})));
  const notice = {
    snapshot: {
      session: origin["session"],
      pendingApproval: origin["pendingApproval"],
      queue: origin["queue"],
    },
  };
  const controllerSeen = notification(window.connection, "runtime.session.stop.state");
  run.ctx?.fanout(encodeRpcNotification("runtime.session.stop.state", notice));
  expect(JSON.stringify((await controllerSeen).params)).toContain(MARKER);
  await eventually(() => expect(wakeFrames.join("")).toContain("runtime.session.stop.state"));
  // Nor does one with neither a profile nor a queue.
  const bare = notification(window.connection, "runtime.session.usage");
  run.ctx?.fanout(
    encodeRpcNotification("runtime.session.usage", {
      snapshot: { session: origin["session"], pendingApproval: origin["pendingApproval"] },
    }),
  );
  expect(JSON.stringify((await bare).params)).toContain(MARKER);
  await eventually(() => expect(wakeFrames.join("")).toContain("runtime.session.usage"));

  // The offers reply names the call's selectors, so a non-controller is refused it.
  const offers = encodeRpcRequest("client.approval.offers.get", "offers", {
    approval: controlValue(approval),
  });
  const refused = parseRpcEnvelope(await wake.connection.sendFrame(offers));
  expect(refused).toMatchObject({ error: { code: -32001 } });
  expect(JSON.stringify(refused)).toContain("client.approval.offers.get refused");
  expect(JSON.stringify(parseRpcEnvelope(await window.connection.sendFrame(offers)))).toContain(
    "offers",
  );

  expect(wakeFrames.join("")).not.toContain(MARKER);
  expect(wakeFrames.join("")).not.toContain("pendingApproval");
  expect(windowFrames.join("")).toContain(MARKER);
  const finished = notification(window.connection, "runtime.session.terminal");
  await window.peer.decideApproval(approval, "allow-once");
  await finished;
});
