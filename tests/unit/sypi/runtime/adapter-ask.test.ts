import { expect, it } from "vitest";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createRuntimeAdapter } from "../../../../apps/sypi/src/runtime/adapter.ts";

it("a question the model asked is pending until the runtime stops reporting it", () => {
  const client = createClientStore({ schedule: () => () => undefined });
  const adapter = createRuntimeAdapter(client);
  const empty = replayEventProjection(
    new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
        cursor: "0",
        state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
        recent: [],
      })}\n`,
    ),
    [],
  );
  if (empty.status !== "applied") throw new Error("test snapshot must be valid");
  const base = { profile: { label: "Default" }, projection: empty.projection, transcript: [] };
  const question = {
    askId: "ask-1",
    callId: "call-1",
    mode: "single" as const,
    question: "Which one?",
    options: [{ label: "a", description: null }],
    recommended: ["a"],
    deadline: null,
  };
  adapter.ingest({
    ...base,
    activity: { todos: [], intent: null, tools: [], asks: [question], jobs: [] },
  });
  client.flush();
  expect(client.get().entities.asks["ask-1"]).toMatchObject({
    sessionId: "s",
    question: "Which one?",
    status: "pending",
  });
  adapter.ingest({ ...base, activity: { todos: [], intent: null, tools: [], asks: [], jobs: [] } });
  client.flush();
  expect(client.get().entities.asks["ask-1"]?.status).toBe("resolved");
  expect(client.get().entities.asks["ask-1"]).not.toHaveProperty("timeoutAnswersNothing");
  // A question whose timeout answers nothing reaches the card with that mark, so it shows no countdown.
  const folder = {
    ...question,
    askId: "ask-2",
    deadline: 1_000,
    timeoutAnswersNothing: true as const,
  };
  adapter.ingest({
    ...base,
    activity: { todos: [], intent: null, tools: [], asks: [folder], jobs: [] },
  });
  client.flush();
  expect(client.get().entities.asks["ask-2"]).toMatchObject({
    status: "pending",
    deadline: 1_000,
    timeoutAnswersNothing: true,
  });
});
