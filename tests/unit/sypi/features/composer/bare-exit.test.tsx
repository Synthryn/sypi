import { describe, expect, it, vi } from "vitest";
import { mount } from "./harness.tsx";

async function submit(
  settings: Record<string, Record<string, unknown>>,
  text: string,
  withMessage = false,
) {
  const m = await mount(settings);
  const run = vi.spyOn(m.actions, "run");
  m.client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "S" });
  if (withMessage)
    m.client.push({
      sessionId: "s1",
      seq: 2,
      type: "message.started",
      messageId: "u1",
      role: "user",
    });
  m.client.flush();
  m.client.switchSession("s1");
  await m.view.user.keyboard(`${text}{Enter}`);
  await m.settle();
  const quit = run.mock.calls.some(([id]) => id === "app.quit");
  await m.view.unmount();
  return { quit, sent: m.sent };
}

describe("composer.bareExit", () => {
  it("quits on a first message of exit, quit or q, and sends nothing", async () => {
    for (const word of ["exit", "quit", "q"]) {
      expect(await submit({ composer: { bareExit: true } }, word)).toEqual({
        quit: true,
        sent: [],
      });
    }
  });

  it("can be turned off, and never takes a longer message or a session that already has messages", async () => {
    expect(await submit({}, "quit")).toEqual({ quit: true, sent: [] });
    expect(await submit({ composer: { bareExit: false } }, "quit")).toEqual({
      quit: false,
      sent: ["quit"],
    });
    expect(await submit({ composer: { bareExit: true } }, "quit now")).toEqual({
      quit: false,
      sent: ["quit now"],
    });
    expect(await submit({ composer: { bareExit: true } }, "quit", true)).toEqual({
      quit: false,
      sent: ["quit"],
    });
  });
});
