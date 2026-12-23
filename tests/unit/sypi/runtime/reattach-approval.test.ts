import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Shared from "../../../../apps/sypi/src/runtime/connect-shared.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../apps/sypi/src/state/client-store.ts";
import { connectRuntime, type RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import { eventually } from "../../../helpers/eventually.ts";

/**
 * Armed, every command read in the two seconds after one first finds a waiting approval comes back
 * empty, as failed reads do: longer than the notices of a new approval take to arrive, so only a
 * read the client asks for again on its own can still describe it.
 */
const fault = vi.hoisted(() => ({ armed: false, until: 0, fired: 0 }));
vi.mock("../../../../apps/sypi/src/runtime/connect-shared.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Shared>();
  return {
    ...actual,
    commandWaiting: async (...args: Parameters<typeof actual.commandWaiting>) => {
      const approval = await actual.commandWaiting(...args);
      if (approval === undefined || !fault.armed) return approval;
      if (fault.until === 0) fault.until = Date.now() + 2000;
      if (Date.now() >= fault.until) return approval;
      fault.fired++;
      return undefined;
    },
  };
});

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

/** A runtime whose model asks to run one command, then finishes once it has the result. */
async function startAsking() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-reattach-"));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspace);
  let requests = 0;
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    commandPolicy: {
      grants: [{ id: "fixture-node", executable: process.execPath, directory: "." }],
    },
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
                        name: "command",
                        arguments: JSON.stringify({
                          executable: process.execPath,
                          argv: ["-e", "console.log('ran')"],
                          cwd: ".",
                          why: "say it ran",
                          intent: null,
                        }),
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
  const { entities } = client.get();
  return Object.values(entities.blocks).map((block) => block.text);
};

const pending = (client: ClientStore) => {
  client.flush();
  return Object.values(client.get().entities.approvals).filter((item) => item.status === "pending");
};

describe("reattaching while a run waits for an approval", () => {
  it("shows the prompt and the pending approval, and the approval still decides the run", async () => {
    const runtime = await startAsking();
    const before = createClientStore({ schedule: () => () => undefined });
    const first = await runtime.attach(before);
    void first.control.send("run the check");
    await eventually(() => expect(pending(before).length).toBe(1));
    // The first client goes away without answering; the run keeps waiting in the runtime.
    await first.close();

    const after = createClientStore({ schedule: () => () => undefined });
    const second = await runtime.attach(after);
    await eventually(() => expect(pending(after).length).toBe(1));
    expect(texts(after)).toContain("run the check");
    const [approval] = pending(after);
    expect(approval?.detail).toBeDefined();

    expect(await second.control.approve(approval?.id ?? "", "once")).toEqual({ ok: true });
    await eventually(() => expect(texts(after)).toContain("All done."));
    expect(pending(after)).toEqual([]);
  }, 30_000);
});

describe("an approval the first read missed", () => {
  it("is read again, described and still decides the run", async () => {
    const runtime = await startAsking();
    const client = createClientStore({ schedule: () => () => undefined });
    const session = await runtime.attach(client);
    fault.armed = true;
    void session.control.send("run the check");
    // Shown bare once asked for, then described by a read the client makes again on its own.
    await eventually(() => expect(pending(client)[0]?.detail !== undefined).toBe(true));
    expect(fault.fired).toBeGreaterThan(0);
    const [approval] = pending(client);
    expect(await session.control.approve(approval?.id ?? "", "once")).toEqual({ ok: true });
    await eventually(() => expect(texts(client)).toContain("All done."));
  }, 30_000);
});
