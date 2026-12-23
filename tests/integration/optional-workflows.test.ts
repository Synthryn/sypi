import { version } from "../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { eventually } from "../helpers/eventually.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { createPluginClient } from "../../packages/client/src/plugin-client.ts";
import { portableContributionMode } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { notification, object, result } from "../helpers/service-provider-rpc.ts";
import { makePluginFixtureWritable } from "../helpers/plugin-activation.ts";

function optionalSchemas(body: ControlObject): ControlObject[] {
  const tools = body["tools"];
  if (!Array.isArray(tools)) throw new Error("Provider request omitted tool catalogue");
  // Package tools are exposed as `<package>__<tool>`; the core tools never contain a double underscore.
  return tools
    .map(object)
    .filter((tool) => typeof tool["name"] === "string" && tool["name"].includes("__"));
}

function toolIdentities(body: ControlObject): string[] {
  const tools = body["tools"];
  if (!Array.isArray(tools)) throw new Error("Provider request omitted tool catalogue");
  const names = tools
    .map((tool) => {
      const name = object(tool)["name"];
      if (typeof name !== "string") throw new Error("Provider tool omitted its identity");
      return name;
    })
    .toSorted();
  expect(new Set(names).size).toBe(names.length);
  return names;
}

it("one admitted optional composition preserves run ownership", async () => {
  const root = realpathSync(
    mkdtempSync(join(realpathSync(tmpdir()), "sypi-workflow-composition-")),
  );
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  for (const id of ["composition", "plain"]) {
    expect(
      store.create(
        {
          id,
          displayName: id,
          revision: "initial",
          sections: {
            authReferences: { local: { credentialReference: "account", modelReference: "model" } },
            pluginConfiguration: {
              local: {
                hostSelections: {
                  loop: { kind: "core" },
                  tools:
                    id === "plain"
                      ? []
                      : [
                          {
                            origin: "local:sypi-goal",
                            packageId: "goal",
                            contributionId: "goal-checkpoint",
                          },
                          {
                            origin: "local:sypi-memory",
                            packageId: "memory",
                            contributionId: "memory.write",
                          },
                        ],
                },
              },
            },
          },
        },
        [],
      ),
    ).toEqual([]);
  }
  let holdNext = false;
  let entered: (() => void) | undefined;
  let release: (() => void) | undefined;
  const started = new Promise<void>((accept) => {
    entered = accept;
  });
  const held = new Promise<void>((accept) => {
    release = accept;
  });
  const requests: ControlObject[] = [];
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "messages",
      label: "Offline composition",
      credentialReference: "account",
      modelReference: "model",
      selection: {
        accountId: "account",
        apiKey: "synthetic-composition-key",
        model: "synthetic-model",
      },
      maxOutputTokens: 64,
      fetcher: async (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("Missing provider request body");
        requests.push(object(JSON.parse(init.body)));
        if (holdNext) {
          holdNext = false;
          entered?.();
          await held;
        }
        const events = [
          {
            type: "message_start",
            message: {
              id: "composition-response",
              type: "message",
              role: "assistant",
              model: "synthetic-model",
              content: [],
              usage: { input_tokens: 1, output_tokens: 0 },
            },
          },
          // A text answer: an empty reply is nudged twice more, which would add requests.
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Done." } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 0 },
          },
          { type: "message_stop" },
        ];
        return new Response(
          events
            .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  // Session streams reach only windows showing that session; a connection without a window hears
  // them all, so it still sees the held turn finish after this window switches to "plain".
  const observer = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  const plugins = createPluginClient(client, portableContributionMode);
  let sequence = 0;
  const terminals: ControlObject[] = [];
  const unsubscribeTerminals = observer.onFrame((frame) => {
    const notice = parseRpcEnvelope(frame);
    if (notice.kind === "notification" && notice.method === "runtime.session.terminal")
      terminals.push(object(notice.params));
  });
  const rpc = async (method: string, params: ControlObject) =>
    object(
      result(
        parseRpcEnvelope(
          await client.sendFrame(encodeRpcRequest(method, `composition-${++sequence}`, params)),
        ),
      ),
    );
  const submit = async (submissionId: string) => {
    const opened = await rpc("client.runtime.open", {});
    return rpc("client.session.submit", {
      sequenceId: submissionId,
      selectionRevision: opened["selectionRevision"],
      payload: { text: "Composition control" },
    });
  };
  const complete = async () => {
    const submissionId = `turn-${++sequence}`;
    const terminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === submissionId,
    );
    expect(await submit(submissionId)).toMatchObject({ status: "admitted" });
    expect(await terminal).toMatchObject({ params: { status: "completed" } });
  };
  try {
    await peer.openWorkspace();
    await peer.selectProfile("plain");
    await complete();
    expect(requests).toHaveLength(1);
    expect(optionalSchemas(requests[0] ?? {})).toEqual([]);
    const bareTools = toolIdentities(requests[0] ?? {});
    await peer.selectProfile("composition");
    const artifacts: Record<string, string> = {};
    for (const name of ["goal", "memory", "plan"]) {
      const artifactPath = resolve(".cache", "catalog", `sypi-${name}-${version()}.tgz`);
      const sha256 = `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`;
      artifacts[name] = sha256;
      const review = await rpc("client.plugins.review", { artifactPath, sha256 });
      await rpc("client.plugins.approve", { reviewId: review["reviewId"] });
    }
    expect(requests).toHaveLength(1);
    // Installation changed profile/package revisions; explicitly reopen this fixture's draft.
    await peer.discardDraft("composition");
    await peer.loadDraft("composition");
    holdNext = true;
    const heldSubmissionId = `turn-${++sequence}`;
    const terminal = notification(
      observer,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === heldSubmissionId,
    );
    expect(await submit(heldSubmissionId)).toMatchObject({ status: "admitted" });
    await started;
    const admitted = requests[1];
    expect(admitted).toBeDefined();
    if (!admitted) throw new Error("Composition was not dispatched");
    const schemas = optionalSchemas(admitted);
    // goal: checkpoint + complete; memory: write, read, search, recall, pin, edit, reflect,
    // delete, address; plan: submit.
    expect(schemas).toHaveLength(12);
    expect(toolIdentities(admitted).filter((name) => !bareTools.includes(name))).toEqual(
      toolIdentities({ tools: schemas }),
    );
    await peer.selectProfile("plain");
    // Plan's request hooks bind it to the held run, so a drain waits for that run to finish.
    const removing = plugins.removePlugin("local:sypi-plan", "plan", "drain", true);
    let early = "waiting";
    void removing.then(
      () => (early = "settled"),
      () => (early = "settled"),
    );
    // A round trip through the same runtime: a removal that did not wait would have replied first.
    await rpc("client.runtime.open", {});
    expect(early).toBe("waiting");
    release?.();
    expect(await terminal).toMatchObject({ params: { status: "completed" } });
    // The terminal notice precedes the lease release by a scheduling turn; removal is repeatable
    // and completes once the run's generation lease is gone.
    let settled = await removing;
    await eventually(async () => {
      if (settled.status === "removal-incomplete")
        settled = await plugins.removePlugin("local:sypi-plan", "plan", "drain", true);
      expect(settled).toMatchObject({ status: "removed", remaining: [] });
    });
    await peer.discardDraft("plain");
    await peer.loadDraft("plain");
    await complete();
    expect(requests).toHaveLength(3);
    expect(toolIdentities(requests[2] ?? {})).toEqual(bareTools);
    await peer.selectProfile("composition");
    expect(await peer.getAdmissionMetadata?.(heldSubmissionId)).toMatchObject({
      profileId: "composition",
      completion: "completed",
    });
    const heldTerminals = terminals.filter((notice) => notice["submissionId"] === heldSubmissionId);
    expect(heldTerminals).toHaveLength(1);
    expect(heldTerminals[0]).toMatchObject({ submissionId: heldSubmissionId, status: "completed" });
    process.stdout.write(
      JSON.stringify({
        evidence: "optional-composition",
        artifacts,
        selectedToolSchemas: schemas.length,
        optionalSchemaBytes: Buffer.byteLength(JSON.stringify(schemas)),
        providerCalls: requests.length,
        profileAfterSwitch: "plain",
      }) + "\n",
    );
  } finally {
    release?.();
    unsubscribeTerminals();
    await observer.close();
    await client.close();
    await app.waitForActiveDispatches();
    await app.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
