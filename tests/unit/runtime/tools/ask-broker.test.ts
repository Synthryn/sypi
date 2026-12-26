import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ActivityEvent } from "../../../../packages/protocol/src/event-contract.ts";
import type { JournalScope } from "../../../../packages/runtime/src/storage/journal.ts";
import { AskBroker, type AskArguments } from "../../../../packages/runtime/src/tools/ask.ts";

const identity = { runtimeId: "r", historyId: "h", sessionId: "s1" };
const scope = (sessionId: string): JournalScope => ({
  identity: { ...identity, sessionId },
  clientId: "c",
  submissionId: "sub",
});
const args = (timeoutSeconds: number | null = null): AskArguments => ({
  question: "Which?",
  mode: "single",
  options: [{ label: "a", description: null }],
  recommended: ["a"],
  timeoutSeconds,
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function ask(broker: AskBroker, sessionId = "s1", timeout: number | null = null) {
  const events: ActivityEvent[] = [];
  const result = broker.ask({
    sink: (event) => events.push(event),
    scope: scope(sessionId),
    callId: "call",
    args: args(timeout),
  });
  return { events, result };
}

it("lists the waiting questions of a conversation until they are answered", async () => {
  const broker = new AskBroker();
  const { events, result } = ask(broker);
  ask(broker, "other");
  const [waiting] = broker.pendingFor({ ...identity, sessionId: "s1" });
  expect(waiting).toMatchObject({ kind: "ask.requested", question: "Which?", deadline: null });
  expect(waiting).toEqual(events[0]);
  expect(broker.pendingFor({ ...identity, sessionId: "s1" })).toHaveLength(1);
  expect(broker.answer(waiting?.askId ?? "", { selected: ["a"], text: "" })).toBe("accepted");
  await result;
  expect(broker.pendingFor({ ...identity, sessionId: "s1" })).toEqual([]);
  expect(broker.pendingFor({ ...identity, sessionId: "other" })).toHaveLength(1);
});

it("skips a question nobody can see once no client has been attached for the configured time", async () => {
  const broker = new AskBroker();
  broker.configure({ enabled: true, timeoutSeconds: 0, unattendedMinutes: 2 });
  broker.attached = () => false;
  const { events, result } = ask(broker);
  await vi.advanceTimersByTimeAsync(110_000);
  expect(broker.pendingFor(identity)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await result).toEqual({ outcome: "skipped", selected: [], text: null });
  expect(events.at(-1)).toMatchObject({ kind: "ask.resolved", outcome: "skipped" });
});

it("restarts the wait when a client attaches in between", async () => {
  const broker = new AskBroker();
  broker.configure({ enabled: true, timeoutSeconds: 0, unattendedMinutes: 2 });
  let attached = false;
  broker.attached = () => attached;
  const { result } = ask(broker);
  await vi.advanceTimersByTimeAsync(100_000);
  attached = true;
  await vi.advanceTimersByTimeAsync(30_000);
  attached = false;
  await vi.advanceTimersByTimeAsync(100_000);
  expect(broker.pendingFor(identity)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await result).toMatchObject({ outcome: "skipped" });
});

it("never skips while a client is attached, with 0 minutes, or when the question has its own deadline", async () => {
  const broker = new AskBroker();
  broker.configure({ enabled: true, timeoutSeconds: 0, unattendedMinutes: 1 });
  broker.attached = () => true;
  ask(broker);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(broker.pendingFor(identity)).toHaveLength(1);

  const never = new AskBroker();
  never.configure({ enabled: true, timeoutSeconds: 0, unattendedMinutes: 0 });
  never.attached = () => false;
  ask(never);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(never.pendingFor(identity)).toHaveLength(1);

  const timed = new AskBroker();
  timed.configure({ enabled: true, timeoutSeconds: 0, unattendedMinutes: 1 });
  timed.attached = () => false;
  const { result } = ask(timed, "s1", 300);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(timed.pendingFor(identity)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(200_000);
  expect(await result).toMatchObject({ outcome: "timed-out", selected: ["a"] });
});

it("times out by the wall clock, so a deadline passed while asleep ends the wait on waking", async () => {
  const broker = new AskBroker();
  const { result } = ask(broker, "s1", 600);
  // Asleep: the wall clock jumps, timers only see the time awake.
  vi.setSystemTime(Date.now() + 3_600_000);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(broker.pendingFor(identity)).toHaveLength(0);
  expect(await result).toMatchObject({ outcome: "timed-out", selected: ["a"] });
});

it("stops counting once the person starts on the question", async () => {
  const broker = new AskBroker();
  const { events } = ask(broker, "s1", 10);
  const [waiting] = broker.pendingFor(identity);
  expect(broker.hold(waiting?.askId ?? "")).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(broker.pendingFor(identity)).toMatchObject([{ deadline: null }]);
  expect(events).toHaveLength(1);
});
