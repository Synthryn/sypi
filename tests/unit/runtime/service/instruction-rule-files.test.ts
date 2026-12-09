import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";

// The request adds the built-in base before, and the environment line inside, what the preview shows.
const withoutEnvironment = (text: unknown): string =>
  String(text).replace(/\n\nEnvironment: [^\n]*/u, "");
function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as ControlObject;
}
let nextId = 0;
async function rpc(connection: PrivateLocalConnection, method: string, params: ControlObject) {
  const reply = parseRpcEnvelope(
    await connection.sendFrame(encodeRpcRequest(method, `rules-${++nextId}`, params)),
  );
  if (reply.kind !== "response" || "error" in reply)
    throw new Error(`request failed: ${JSON.stringify(reply)}`);
  return object(reply.result);
}

it("rule files reach the preview and the next request, follow the setting, and are re-read", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-rule-files-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  writeFileSync(join(workspaceDirectory, "AGENTS.md"), "Agents rule.");
  writeFileSync(join(workspaceDirectory, "CLAUDE.md"), "Claude rule.");
  const sent: unknown[] = [];
  let application: PrivateRuntimeApplication | undefined;
  let user: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "responses",
        label: "Rule files",
        credentialReference: "credential",
        modelReference: "model-reference",
        selection: { accountId: "account", apiKey: "dummy-key", model: "model" },
        fetcher: async (_url, init) => {
          if (typeof init?.body !== "string") throw new Error("provider request body is not text");
          sent.push(object(JSON.parse(init.body))["instructions"]);
          return new Response(
            'event: response.completed\ndata: {"type":"response.completed","response":{"id":"rules","status":"completed","output":[{"id":"m","type":"message","status":"completed","role":"assistant","content":[{"type":"output_text","text":"Done."}]}]}}\n\n',
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      },
    });
    user = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const connection = user;
    const profileId = object((await rpc(connection, "client.runtime.open", {}))["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("missing profile");
    await rpc(connection, "client.profile.instructions.set", { profileId, text: "Profile text." });
    const preview = () => rpc(connection, "client.profile.instructions.preview", { profileId });

    const first = await preview();
    expect(first["instructions"]).toContain("Profile text.\n\nWorkspace rule files");
    expect(first["instructions"]).toContain("### AGENTS.md\nAgents rule.");
    expect(first["instructions"]).not.toContain("Claude rule.");
    // The client peer's own check of the preview accepts rule-file sources.
    expect(
      (await createRemoteProfilePeer(connection).previewInstructions?.(profileId))?.["sources"],
    ).toEqual(first["sources"]);
    expect(first["sources"]).toEqual([
      { kind: "profile-instructions", id: profileId },
      { kind: "rule-file", id: "AGENTS.md" },
    ]);

    await rpc(connection, "client.profile.context.settings.set", {
      profileId,
      updates: { ruleFiles: "AGENTS.md, CLAUDE.md" },
    });
    writeFileSync(join(workspaceDirectory, "AGENTS.md"), "Agents rule, edited.");
    const second = await preview();
    expect(second["instructions"]).toContain("Agents rule, edited.");
    expect(second["instructions"]).toContain("### CLAUDE.md\nClaude rule.");

    await rpc(connection, "client.profile.context.settings.set", {
      profileId,
      updates: { ruleFiles: "" },
    });
    expect((await preview())["instructions"]).toMatch(
      /^Meta addresses name things[\s\S]*\n\nProfile text\.$/u,
    );
    await rpc(connection, "client.profile.context.settings.set", {
      profileId,
      updates: { ruleFiles: "AGENTS.md,../x" },
    }).then(
      () => expect.unreachable("an unknown source is refused"),
      (error: Error) => expect(error.message).toContain("invalid Context settings"),
    );

    await rpc(connection, "client.profile.context.settings.set", {
      profileId,
      updates: { ruleFiles: "CLAUDE.md" },
    });
    const terminal = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("terminal unavailable")), 2500);
      const stop = connection.onFrame((bytes) => {
        const notice = parseRpcEnvelope(bytes);
        if (notice.kind === "notification" && notice.method === "runtime.session.terminal") {
          clearTimeout(timer);
          stop();
          resolve();
        }
      });
    });
    expect(
      await rpc(connection, "client.session.submit", {
        sequenceId: "rules-submit",
        payload: { text: "Go." },
        selectionRevision: (await rpc(connection, "client.runtime.open", {}))["selectionRevision"],
      }),
    ).toMatchObject({ status: "admitted" });
    await terminal;
    expect(sent).toHaveLength(1);
    expect(withoutEnvironment(sent[0]).endsWith((await preview())["instructions"] as string)).toBe(
      true,
    );
    expect(sent[0]).toContain("### CLAUDE.md\nClaude rule.");
    expect(sent[0]).not.toContain("Agents rule");
  } finally {
    await user?.close();
    await application?.waitForActiveDispatches();
    await application?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 10_000);
