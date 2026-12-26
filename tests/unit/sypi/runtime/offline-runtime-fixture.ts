import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../apps/sypi/src/state/client-store.ts";
import { connectRuntime, type RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import { eventually } from "../../../helpers/eventually.ts";

export const chunk = (content: string): string =>
  `data: ${JSON.stringify({
    id: "c",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "qwen-3.8-27b",
    choices: [{ index: 0, delta: { reasoning: "ok", content }, finish_reason: "stop" }],
  })}\n\ndata: [DONE]\n\n`;

export const textsOf = (client: ClientStore, sessionId: string): string[] => {
  client.flush();
  const { entities } = client.get();
  return (entities.sessions[sessionId]?.messageIds ?? []).flatMap((id) =>
    (entities.messages[id]?.blockIds ?? []).map((block) => entities.blocks[block]?.text ?? ""),
  );
};

export interface OfflineRuntime {
  readonly session: RuntimeSession;
  readonly client: ClientStore;
  readonly requests: string[];
  /** Holds the next provider reply until the returned function runs. */
  hold(): () => void;
}

/** A real runtime over a throwaway state directory whose model answers "answer N" to request N. */
export async function startOfflineRuntime(
  cleanup: (() => Promise<void>)[],
): Promise<OfflineRuntime> {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-offline-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const requests: string[] = [];
  let held: Promise<void> | undefined;
  const fetcher: typeof fetch = async (_input, init) => {
    requests.push(typeof init?.body === "string" ? init.body : "");
    await held;
    return new Response(chunk(`answer ${requests.length}`), {
      headers: { "content-type": "text/event-stream" },
    });
  };
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "chat-completions",
      service: "cerebras",
      cerebras: { reasoningEffort: "low", clearThinking: true },
      label: "Offline",
      credentialReference: "offline-credential",
      modelReference: "offline-model",
      selection: { accountId: "offline-account", apiKey: "offline-key", model: "qwen-3.8-27b" },
      fetcher,
    },
  });
  const client = createClientStore({ schedule: () => () => undefined });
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
  return {
    session,
    client,
    requests,
    hold() {
      let release!: () => void;
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        held = undefined;
        release();
      };
    },
  };
}

/** Sends `text` and waits until `answer` shows and the run is over. */
export async function ask(
  runtime: OfflineRuntime,
  sessionId: string,
  text: string,
  answer: string,
): Promise<void> {
  expect(await runtime.session.control.send(text)).toEqual({
    ok: true,
    submissionId: expect.any(String),
  });
  await eventually(() => expect(textsOf(runtime.client, sessionId)).toContain(answer));
  // The reply streams in before the run ends; a switch is only allowed once it has.
  await eventually(() => {
    runtime.client.flush();
    expect(
      Object.values(runtime.client.get().entities.runs).filter((run) => run.status === "running"),
    ).toEqual([]);
  });
}
