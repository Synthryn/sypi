import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectRuntime } from "../../../../apps/sypi/src/runtime/connect.ts";
import { withFinished, writtenStore } from "../../../../apps/sypi/src/shell/inline-written.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { eventually } from "../../../helpers/eventually.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

const chunk = (delta: object, finish: string | null): string =>
  `data: ${JSON.stringify({
    id: "c",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "qwen-3.8-27b",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
const sse = (body: string): Response =>
  new Response(body, { headers: { "content-type": "text/event-stream" } });
const says = (content: string): Response =>
  sse(`${chunk({ content }, null)}${chunk({}, "stop")}data: [DONE]\n\n`);

/**
 * What the inline presentation prints, line by line as each message is written, over a real runtime
 * whose model gives `replies` in turn. Every change is drawn at once, so the end of a run is always
 * on screen before the read that brings its saved rows.
 */
async function printing(replies: (() => Response)[]) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-inline-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    grants: [{ id: "files", directory: ".", operations: ["read"] }],
    provider: {
      kind: "chat-completions",
      service: "local",
      local: {
        endpoint: "http://127.0.0.1:1234/v1/chat/completions",
        capabilities: "functions",
        responseMode: "sse",
      },
      label: "Offline",
      credentialReference: "offline-credential",
      modelReference: "offline-model",
      selection: { accountId: "offline-account", apiKey: "", model: "qwen-3.8-27b" },
      fetcher: () => Promise.resolve(replies.shift()?.() ?? says("TOO MANY REQUESTS")),
    },
  });
  const client = createClientStore({
    schedule: (flush) => {
      queueMicrotask(flush);
      return () => undefined;
    },
  });
  const printed: string[] = [];
  client.subscribe(() => {
    const state = client.get();
    const ledger = writtenStore(client);
    const before = ledger.get().entries.length;
    ledger.set((now) => withFinished(now, state, state.activeSessionId ?? ""));
    for (const entry of ledger.get().entries.slice(before)) {
      if (entry.kind !== "message") continue;
      const message = state.entities.messages[entry.id];
      const texts = message?.blockIds.map((id) => state.entities.blocks[id]?.text ?? "") ?? [];
      const calls = message?.toolCallIds.map(() => "tool call") ?? [];
      printed.push([...texts, ...calls, message?.failure?.reason ?? ""].join("").trim());
    }
  });
  const session = await connectRuntime(
    { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
    workspaceDirectory,
    client,
  );
  cleanup.push(async () => {
    await session.close();
    await app.waitForActiveDispatches();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { printed, session };
}

describe("inline mode over a real runtime", () => {
  it("prints the words before a refused tool call above the answer", async () => {
    const call = { name: "read", arguments: '{"nonsense":1}' };
    const t = await printing([
      () =>
        sse(
          `${chunk({ content: "OPENING" }, null)}${chunk(
            { tool_calls: [{ index: 0, id: "call-1", type: "function", function: call }] },
            "tool_calls",
          )}data: [DONE]\n\n`,
        ),
      () => says("ANSWER"),
    ]);
    await t.session.control.send("QUESTION");
    await eventually(() => expect(t.printed).toContain("ANSWER"));
    expect(t.printed.filter((line) => line !== "tool call")).toEqual([
      "QUESTION",
      "OPENING",
      "ANSWER",
    ]);
  });

  it("prints why a request failed under the text that had arrived", async () => {
    const error = `data: ${JSON.stringify({ error: { message: "MODEL OVERLOADED" } })}\n\n`;
    const t = await printing([() => sse(`${chunk({ content: "PARTIAL" }, null)}${error}`)]);
    await t.session.control.send("QUESTION");
    await eventually(() => expect(t.printed.length).toBeGreaterThanOrEqual(2));
    expect(t.printed).toEqual(["QUESTION", expect.stringMatching(/^PARTIAL.*MODEL OVERLOADED/su)]);
  });
});
