import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SypiConfig } from "../../../../apps/sypi/src/config/schema.ts";
import type { Notice } from "../../../../apps/sypi/src/features/notifications/notifier.ts";
import { watchEvents } from "../../../../apps/sypi/src/features/notifications/watch.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { connectRuntime, type RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import { eventually } from "../../../helpers/eventually.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

const chunk = (delta: Record<string, unknown>, finish: string | null): string =>
  `data: ${JSON.stringify({
    id: "c",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "qwen-3.8-27b",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;

const sse = (delta: Record<string, unknown>, finish: string): Response =>
  new Response(
    `${chunk({ role: "assistant", ...delta }, null)}${chunk({}, finish)}data: [DONE]\n\n`,
    {
      headers: { "content-type": "text/event-stream" },
    },
  );

/** A runtime whose model asks to read one file, then finishes once it has the result. */
async function startAsking() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-reattach-"));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspace);
  writeFileSync(join(workspace, "notes.txt"), "notes\n");
  let requests = 0;
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    grants: [{ id: "fixture-files", directory: ".", operations: ["read"] }],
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
      selection: {
        accountId: "offline-account",
        apiKey: "",
        model: "qwen-3.8-27b",
      },
      fetcher: () => {
        requests++;
        return Promise.resolve(
          requests === 1
            ? sse(
                {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call-1",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ path: "notes.txt" }),
                      },
                    },
                  ],
                },
                "tool_calls",
              )
            : sse({ content: "All done." }, "stop"),
        );
      },
    },
  });
  cleanup.push(async () => {
    await app.waitForActiveDispatches();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    attach: async (client: ClientStore): Promise<RuntimeSession> => {
      const session = await connectRuntime(
        { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
        workspace,
        client,
      );
      cleanup.push(() => session.close());
      return session;
    },
  };
}

const texts = (client: ClientStore): string[] => {
  client.flush();
  return Object.values(client.get().entities.blocks).map((block) => block.text);
};

const pending = (client: ClientStore) => {
  client.flush();
  return Object.values(client.get().entities.approvals).filter((item) => item.status === "pending");
};

describe("a tool approval waiting in a session another window shows", () => {
  it("waits here too, opens its own session from the notice, and is answered here", async () => {
    const runtime = await startAsking();
    const elsewhere = createClientStore({ schedule: () => () => undefined });
    const watching = await runtime.attach(elsewhere);
    const asking = createClientStore({ schedule: () => () => undefined });
    const second = await runtime.attach(asking);
    const opened = await second.control.newSession?.();
    if (opened?.ok !== true) throw new Error("the second window did not open a new chat");
    expect(opened.sessionId).not.toBe(watching.sessionId);
    const sent: Notice[] = [];
    watchEvents({
      client: elsewhere,
      app: createAppStore({ themeId: "x", runtime: undefined }),
      config: createStore<SypiConfig>(testConfig({})),
      outside: watching.queue.outside,
      send: (notice) => void sent.push(notice),
    });

    expect(await second.control.send("read the notes")).toEqual({
      ok: true,
      submissionId: expect.any(String),
    });
    await eventually(() => expect(pending(asking).length).toBe(1));
    await eventually(() => expect(pending(elsewhere).length).toBe(1));
    await eventually(() =>
      expect(sent.map((notice) => [notice.event, notice.sessionId])).toEqual([
        ["approval", opened.sessionId],
      ]),
    );

    const [approval] = pending(elsewhere);
    expect(approval?.id).toBe(pending(asking)[0]?.id);
    expect(await watching.control.approve(approval?.id ?? "", "once")).toEqual({ ok: true });
    await eventually(() => expect(texts(asking)).toContain("All done."));
    await eventually(() => expect(pending(elsewhere)).toEqual([]));
  });
});
