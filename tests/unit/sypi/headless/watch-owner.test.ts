import { expect, it } from "vitest";
import { watchRun, type HeadlessEvent } from "../../../../apps/sypi/src/headless/watch.ts";

const nothing = {
  sessions: { s: { id: "s", messageIds: [] } },
  runs: {},
  messages: {},
  blocks: {},
  toolCalls: {},
  approvals: {},
  asks: {},
};

const approval = (id: string, runId: string) => ({
  id,
  runId,
  status: "pending",
  prompt: "",
  detail: { tool: "command", arguments: "", scope: "once" },
});

it("answers only for the run it submitted in a session others use", () => {
  let entities: unknown = nothing;
  let changed: (() => void) | undefined;
  const client = {
    flush: () => {},
    get: () => ({ activeSessionId: "s", entities }),
    subscribe: (listener: () => void) => ((changed = listener), () => (changed = undefined)),
  } as unknown as Parameters<typeof watchRun>[0];
  const events: HeadlessEvent[] = [];
  const watch = watchRun(client, (event) => events.push(event), undefined, false, true);
  entities = {
    ...nothing,
    runs: {
      theirs: { id: "theirs", sessionId: "s", status: "running" },
      mine: { id: "mine", sessionId: "s", status: "running" },
    },
    approvals: { a: approval("a", "theirs"), b: approval("b", "mine") },
  };
  changed?.();
  expect(events).toEqual([]);
  watch.claim("mine");
  expect(events.map((event) => event.type === "approval_request" && event.approvalId)).toEqual([
    "b",
  ]);
  expect([watch.owns("mine"), watch.owns("theirs")]).toEqual([true, false]);
});
