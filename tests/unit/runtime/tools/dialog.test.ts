import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ActivityEvent } from "../../../../packages/protocol/src/event-contract.ts";
import { AskBroker } from "../../../../packages/runtime/src/tools/ask.ts";
import { askDialog } from "../../../../packages/runtime/src/tools/dialog.ts";

const identity = { runtimeId: "r", historyId: "h", sessionId: "s" };
const origin = { id: "deployer", origin: "catalog" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function open(
  spec: Parameters<typeof askDialog>[0]["spec"],
  broker = new AskBroker(),
  timeoutAnswersNothing?: true,
) {
  const events: ActivityEvent[] = [];
  const controller = new AbortController();
  const result = askDialog({
    broker,
    sink: (event) => events.push(event),
    identity,
    origin,
    spec,
    signal: controller.signal,
    ...(timeoutAnswersNothing ? { timeoutAnswersNothing } : {}),
  });
  const request = () => {
    const event = events[0];
    if (event?.kind !== "ask.requested") throw new Error("no request");
    return event;
  };
  return { broker, events, result, request, controller };
}

it("shows a confirm as a two-option card naming the asker and reports which button was pressed", async () => {
  const { broker, result, request } = open({
    kind: "dialog.ask",
    dialog: "confirm",
    title: "Overwrite?",
    message: "It exists",
    confirmLabel: "Overwrite",
    declineLabel: "Keep",
  });
  expect(request()).toMatchObject({
    origin,
    mode: "single",
    question: "Overwrite?\nIt exists",
    recommended: ["Keep"],
  });
  expect(request().options.map((option) => option.label)).toEqual(["Overwrite", "Keep"]);
  broker.answer(request().askId, { selected: ["Overwrite"], text: "" });
  expect(await result).toMatchObject({ outcome: "answered", confirmed: true });
});

it("declines a confirm that nobody answers, and a dismissed one", async () => {
  const waiting = open({
    kind: "dialog.ask",
    dialog: "confirm",
    title: "Sure?",
    timeoutSeconds: 5,
  });
  // A plain plugin dialog's timeout answers its recommended option, so the card counts down to it.
  expect(waiting.request()).not.toHaveProperty("timeoutAnswersNothing");
  await vi.advanceTimersByTimeAsync(5000);
  expect(await waiting.result).toMatchObject({ outcome: "timed-out", confirmed: false });
  const dismissed = open({ kind: "dialog.ask", dialog: "confirm", title: "Sure?" });
  dismissed.broker.answer(dismissed.request().askId, null);
  expect(await dismissed.result).toMatchObject({ outcome: "skipped", confirmed: false });
});

it("returns the typed text of an input and the chosen labels of a select", async () => {
  const input = open({ kind: "dialog.ask", dialog: "input", title: "Name" });
  expect(input.request()).toMatchObject({ mode: "text", options: [] });
  input.broker.answer(input.request().askId, { selected: [], text: " v2 " });
  expect(await input.result).toEqual({ outcome: "answered", selected: [], text: "v2" });
  const select = open({
    kind: "dialog.ask",
    dialog: "select",
    title: "Stages",
    multiple: true,
    options: [{ label: "a" }, { label: "b" }],
  });
  expect(select.request().mode).toBe("multiple");
  select.broker.answer(select.request().askId, { selected: ["a", "b"], text: "" });
  expect(await select.result).toMatchObject({ selected: ["a", "b"] });
});

it("withdraws the card when the call is cancelled, and shows nothing without a client", async () => {
  const live = open({ kind: "dialog.ask", dialog: "input", title: "Name" });
  live.controller.abort();
  expect(await live.result).toBe("cancelled");
  expect(live.events.at(-1)).toMatchObject({ kind: "ask.resolved", outcome: "cancelled" });
  const broker = new AskBroker();
  broker.attached = () => false;
  const none = open({ kind: "dialog.ask", dialog: "input", title: "Name" }, broker);
  expect(await none.result).toMatchObject({ outcome: "unavailable" });
  expect(none.events).toEqual([]);
});
