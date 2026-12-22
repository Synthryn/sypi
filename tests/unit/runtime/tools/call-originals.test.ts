import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ActivityEvent } from "../../../../packages/protocol/src/event-contract.ts";
import { configureRunTools, RunTools } from "../../../../packages/runtime/src/agent/run-tools.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import { retainedCall } from "../../../../packages/runtime/src/sessions/retained-call.ts";
import type { RuntimeCommandExecutionOwner } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { executeAsk, parseAskArguments } from "../../../../packages/runtime/src/tools/ask.ts";
import { TodoStore } from "../../../../packages/runtime/src/tools/todo.ts";
import { executeWait, parseWaitArguments } from "../../../../packages/runtime/src/tools/wait.ts";

const none = { retainedOriginal: () => undefined } as unknown as RuntimeCommandExecutionOwner;

async function setup() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-call-originals-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  const tools = new RunTools({ todos: new TodoStore(join(root, "todos")) });
  configureRunTools(journal, tools);
  const scope: JournalScope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "sub",
  };
  await journal.admit({ scope, payload: { text: "go" } });
  const store = createOriginalStore({ directory: join(root, "originals"), scope, journal });
  const saved = async (callId: string) => {
    const effect = (await journal.readSubmission(scope))?.effects.find(
      (e) => e.effectId === callId,
    );
    if (!effect) throw new Error("effect missing");
    const value = await store.read(effect);
    if (value === undefined) throw new Error("original missing");
    return retainedCall(none, {
      value,
      effect,
      scope,
      profileId: "work",
      root,
      policy: { grants: [] },
    });
  };
  return { root, journal, tools, scope, store, saved };
}

it("keeps what a wait reported so the saved transcript shows its card again", async () => {
  const { root, journal, tools, scope, store, saved } = await setup();
  try {
    const args = parseWaitArguments({ jobs: [], timeoutSeconds: 5, until: "any" });
    if (!args) throw new Error("arguments rejected");
    const result = await executeWait({
      journal,
      scope,
      sessionKey: "s",
      callId: "waiting",
      args: { ...args, jobs: ["ghost"] },
      jobs: tools.jobs,
      originals: store,
      redact: (text) => text,
      signal: undefined,
    });
    expect(result).toMatchObject({ status: "completed", operation: "wait" });
    const call = await saved("waiting");
    expect(call).toMatchObject({
      tool: "wait",
      input: { jobs: ["ghost"], timeoutSeconds: 5, until: "any" },
    });
    expect(JSON.parse(call?.output ?? "{}")).toMatchObject({ jobs: [], unknown: ["ghost"] });
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps a question and its answer, masking the typed text, for the saved transcript", async () => {
  const { root, journal, tools, scope, store, saved } = await setup();
  try {
    const args = parseAskArguments({
      question: "Which token?",
      mode: "text",
      options: null,
      recommended: null,
      timeoutSeconds: null,
    });
    if (!args) throw new Error("arguments rejected");
    let requested!: (event: ActivityEvent) => void;
    const asking = new Promise<ActivityEvent>((accept) => (requested = accept));
    const asked = executeAsk({
      journal,
      scope,
      callId: "asking",
      args,
      broker: tools.asks,
      sink: (event) => requested(event),
      originals: store,
      redact: (text) => text.replaceAll("hunter2", "[redacted]"),
      signal: undefined,
    });
    const waiting = await asking;
    if (waiting.kind !== "ask.requested") throw new Error("no question was asked");
    tools.asks.answer(waiting.askId, { selected: [], text: "it is hunter2" });
    expect(await asked).toMatchObject({ status: "completed", operation: "ask" });
    const call = await saved("asking");
    expect(call).toMatchObject({ tool: "ask", input: { question: "Which token?", mode: "text" } });
    expect(JSON.parse(call?.output ?? "{}")).toMatchObject({
      outcome: "answered",
      text: "it is [redacted]",
    });
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});
