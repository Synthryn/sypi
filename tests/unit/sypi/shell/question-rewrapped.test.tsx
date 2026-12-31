import { expect, it, vi } from "vitest";
import { selectApprovalQueue } from "../../../../apps/sypi/src/features/approvals/model.ts";
import { installLiveClock, mountLive, play } from "./live-client.tsx";

installLiveClock();

it("reads a request again when closing the sidebars wraps it to other rows", async () => {
  const words = Array.from({ length: 900 }, (_, at) => `d${String(at + 1).padStart(3, "0")}`);
  const t = await mountLive({ columns: 130, rows: 18 });
  const waiting = () => selectApprovalQueue(t.client.get()).current?.id;
  await play(() => waiting() !== undefined);
  const push = async (seq: number, event: object): Promise<void> => {
    t.client.push({ sessionId: "fixture-session", seq, ...event } as never);
    t.client.flush();
    await t.settle();
  };
  await push(1_000_001, { type: "approval.resolved", approvalId: waiting(), approved: false });
  await push(1_000_002, {
    type: "ask.requested",
    askId: "q1",
    callId: "dialog-1",
    mode: "single",
    deadline: null,
    question: words.join(" "),
    options: ["Allow", "Deny"].map((label) => ({ label, description: null })),
    recommended: ["Allow"],
    origin: { id: "sypi-goal", origin: "registry.example/goal" },
  });
  const answer = vi.spyOn(t.control, "answerAsk");
  const seen = new Set<string>();
  const page = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(2500);
    await t.settle();
    const frame = t.view.frame();
    for (const word of words) if (frame.includes(word)) seen.add(word);
    await t.view.user.keyboard("{Enter}");
    await t.settle();
  };
  await vi.advanceTimersByTimeAsync(2500);
  await t.settle();
  for (let press = 0; press < 8; press++) await page();
  const before = t.view.frame();
  for (const side of ["left", "right"]) await t.actions.run(`sidebar.${side}.toggle`);
  await t.settle();
  expect(t.view.frame()).not.toBe(before);
  for (let press = 0; press < 90 && answer.mock.calls.length === 0; press++) await page();
  expect(answer, t.view.frame()).toHaveBeenCalledTimes(1);
  expect(words.filter((word) => !seen.has(word))).toEqual([]);
});
