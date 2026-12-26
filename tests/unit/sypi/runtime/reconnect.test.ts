import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { connectRuntime } from "../../../../apps/sypi/src/runtime/connect.ts";
import { withWorkspaceSwitch } from "../../../../apps/sypi/src/runtime/workspace-switch.ts";
import { chunk, textsOf } from "./offline-runtime-fixture.ts";
import { eventually } from "../../../helpers/eventually.ts";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

it("joins a new runtime after the old one is gone, and sends a message it may hold only once", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-reconnect-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspace);
  let requests = 0;
  const client = createClientStore({ schedule: () => () => undefined });
  const runtime = async () => {
    const app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      provider: {
        kind: "chat-completions",
        service: "cerebras",
        cerebras: { reasoningEffort: "low", clearThinking: true },
        label: "Offline",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "key", model: "qwen-3.8-27b" },
        fetcher: () =>
          Promise.resolve(
            new Response(chunk(`reply ${++requests}`), {
              headers: { "content-type": "text/event-stream" },
            }),
          ),
      },
    });
    const session = await connectRuntime(
      { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
      workspace,
      client,
    );
    return { app, session };
  };
  const first = await runtime();
  // The old runtime holds the state directory until it has finished closing.
  let gone: Promise<void> | undefined;
  let second: Awaited<ReturnType<typeof runtime>> | undefined;
  const switched = withWorkspaceSwitch({
    initial: first.session,
    open: async () => {
      await gone;
      second = await runtime();
      return second.session;
    },
    released: () => Promise.resolve(),
    notices: client,
  });
  cleanup.push(async () => {
    await switched.close();
    await second?.app.close();
  });
  const sessionId = first.session.sessionId ?? "";
  expect(await switched.control.send("hello")).toEqual({
    ok: true,
    submissionId: expect.any(String),
  });
  await eventually(() => expect(textsOf(client, sessionId)).toContain("reply 1"));

  await first.app.waitForActiveDispatches();
  gone = first.app.close();
  await gone;
  await eventually(() => expect(textsOf(client, sessionId).join("\n")).toContain("Reconnected"));

  expect(await switched.control.send("again")).toEqual({
    ok: true,
    submissionId: expect.any(String),
  });
  await eventually(() => expect(textsOf(client, sessionId)).toContain("reply 2"));
  expect(requests).toBe(2);
});
