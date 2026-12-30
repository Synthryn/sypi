import { expect, it, vi } from "vitest";
import {
  requestKey,
  selectApprovalQueue,
} from "../../../../apps/sypi/src/features/approvals/model.ts";
import { installLiveClock, mountLive, play } from "./live-client.tsx";

installLiveClock();

type Live = Awaited<ReturnType<typeof mountLive>>;
const ALLOWS = ["approval.allowOnce", "approval.allowAlways"];

/** Presses every allow key, now and for the guard's time after; what still waits. */
const press = async (t: Live) => {
  for (let at = 0; at < 20; at++) {
    for (const action of ALLOWS) await t.actions.run(action);
    await vi.advanceTimersByTimeAsync(200);
  }
  return selectApprovalQueue(t.client.get()).current?.status;
};

/** Whether one press of Allow once answers the request. */
const answered = async (t: Live): Promise<boolean> => {
  await t.actions.run("approval.allowOnce");
  await vi.advanceTimersByTimeAsync(1000);
  return selectApprovalQueue(t.client.get()).current === undefined;
};

it.each(["full", "minimal", "zen", "inline"])(
  "allows no request while a setup flow has the window (%s)",
  async (mode) => {
    const t = await mountLive({ columns: 110, rows: 32 }, { ui: { mode } });
    const flow = t.slots.register({
      slot: "takeover",
      owner: "setup",
      op: { kind: "add" },
      render: () => <span>SETUP</span>,
    });
    await t.settle();
    await play(() => selectApprovalQueue(t.client.get()).current?.detail !== undefined);
    expect(t.view.frame()).toContain("SETUP");
    expect(t.view.frame()).not.toMatch(/once/u);
    expect(await press(t)).toBe("pending");

    if (flow.ok) flow.registration.dispose();
    await play(() => /once/u.test(t.view.frame()));
    // Now it is on screen: the guard's time later the keys allow it.
    await vi.advanceTimersByTimeAsync(5000);
    await t.settle();
    expect(await answered(t)).toBe(true);
  },
);

it("allows a shown request no longer once a setup flow has taken the window", async () => {
  const t = await mountLive({ columns: 110, rows: 32 });
  await play(() => t.view.frame().includes("Allow once"));
  await vi.advanceTimersByTimeAsync(5000);
  await t.settle();
  const { current } = selectApprovalQueue(t.client.get());
  expect(t.approvals.armed.current).toBe(current && requestKey(current));
  t.slots.register({
    slot: "takeover",
    owner: "setup",
    op: { kind: "add" },
    render: () => <span>SETUP</span>,
  });
  await t.settle();
  expect(await press(t)).toBe("pending");
});

it("lets the keys answer with the approval panel turned off, as its setting says", async () => {
  const t = await mountLive({ columns: 110, rows: 32 }, { approvals: { enabled: false } });
  await play(() => selectApprovalQueue(t.client.get()).current?.detail !== undefined);
  expect(await answered(t)).toBe(true);
});
