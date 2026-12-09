import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { c } from "tar";
import { expect, it } from "vitest";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { makePluginFixtureWritable } from "../../../helpers/plugin-activation.ts";
import { pluginToolFixture, toolSelector } from "../../../helpers/plugin-tools.ts";
import { notification } from "../../../helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

const node = realpathSync(process.execPath);

function reply(block: ControlObject) {
  const events = [
    {
      type: "message_start",
      message: {
        id: "message",
        type: "message",
        role: "assistant",
        model: "synthetic-model",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: {
        stop_reason: block["type"] === "tool_use" ? "tool_use" : "end_turn",
        stop_sequence: null,
      },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}
/** A command that leaves `<name>.txt` in the folder it ran in. */
const touch = (name: string): ControlObject => ({
  type: "tool_use",
  id: `command-${name}`,
  name: "command",
  input: {
    executable: node,
    argv: ["-e", `require("fs").writeFileSync("${name}.txt", "ran")`],
    cwd: ".",
    why: "leave a marker",
  },
});
/** True when the latest message is the plain user text `text`, not a tool result. */
const asks = (body: ControlObject, text: string) => {
  const last = JSON.stringify((body["messages"] as unknown[]).at(-1));
  return last.includes(text) && !last.includes("tool_result");
};

async function fixture() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-isolated-approval-")));
  const stateDirectory = join(root, "state");
  mkdirSync(stateDirectory, { mode: 0o700 });
  const runtimeId = `private-${createHash("sha256").update(stateDirectory).digest("hex").slice(0, 32)}`;
  const plugin = await pluginToolFixture("profile", undefined, runtimeId);
  const workspaceDirectory = join(plugin.root, "workspace");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: workspaceDirectory,
    });
  writeFileSync(join(workspaceDirectory, "note.txt"), "note");
  git("init", "-q");
  git("add", "note.txt");
  git("commit", "-qm", "init");
  const registration = plugin.registry.discover().find((entry) => entry.descriptor.kind === "tool");
  if (!registration) throw new Error("tool not registered");

  const directory = join(root, "package");
  mkdirSync(directory);
  const descriptors = plugin.registry.discover().map((entry) => entry.descriptor);
  const manifest = JSON.parse(
    readFileSync(join(plugin.root, "activation-tool-instance", "plugin-manifest.json"), "utf8"),
  );
  manifest.permissionMode = "inherit-profile";
  manifest.entry = {
    kind: "process",
    command: "node",
    args: [
      "live-peer.mjs",
      "route",
      "null",
      JSON.stringify(descriptors),
      JSON.stringify(portableContributionMode),
    ],
  };
  manifest.runtimes = [{ kind: "node", range: "22.x", managed: false }];
  writeFileSync(join(directory, "plugin-manifest.json"), JSON.stringify(manifest));
  const files = ["live-peer.mjs", "customization.mjs", "child-work.mjs"];
  for (const name of files)
    copyFileSync(
      fileURLToPath(new URL(`../../../fixtures/protocol-peer/${name}`, import.meta.url)),
      join(directory, name),
    );
  const artifactPath = join(root, "children.tgz");
  c({ cwd: directory, gzip: true, sync: true, file: artifactPath, portable: true }, [
    "plugin-manifest.json",
    ...files,
  ]);

  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "profile",
        displayName: "Parent",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
          pluginConfiguration: {
            local: {
              hostSelections: { loop: { kind: "core" }, tools: [toolSelector] },
              hostChildWork: {
                roles: [
                  {
                    ...toolSelector,
                    roleId: "review",
                    revision: "role-1",
                    label: "Reviewer",
                    credentialReference: "child-credential",
                    modelReference: "child-model",
                    effort: null,
                    instructions: "Run the one command you are given",
                    fileGrantIds: [],
                    tools: [{ kind: "core", id: "command" }],
                  },
                ],
                limits: { providerRequests: 4, active: 1, queued: 1, total: 4 },
              },
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);

  // What the parent and the child each ask their model to run next.
  let childCommand = "never";
  const provider = {
    kind: "messages" as const,
    label: "Offline parent",
    credentialReference: "credential",
    modelReference: "model",
    selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
    maxOutputTokens: 128,
    fetcher: async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string) as ControlObject;
      if (asks(body, "Use isolated child")) {
        const tools = body["tools"] as ControlObject[];
        const tool = tools.find((entry) => JSON.stringify(entry).includes("schema-sentinel"));
        return tool
          ? reply({
              type: "tool_use",
              id: "parent-tool",
              name: tool["name"],
              input: { marker: "child-isolated" },
            })
          : reply({ type: "text", text: "No child tool selected" });
      }
      if (asks(body, "Run directly")) return reply(touch("direct"));
      return reply({ type: "text", text: "Parent completed" });
    },
  };
  const childProvider = {
    ...provider,
    label: "Offline child",
    credentialReference: "child-credential",
    modelReference: "child-model",
    fetcher: async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string) as ControlObject;
      return asks(body, "Review child")
        ? reply(touch(childCommand))
        : reply({ type: "text", text: "Child done" });
    },
  };
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider,
    additionalProviders: [childProvider],
    commandPolicy: {
      limits: {
        deadlineMs: 10_000,
        cleanupBudgetMs: 1_000,
        terminationGraceMs: 100,
        maxStdoutBytes: 1024,
        maxStderrBytes: 1024,
      },
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  // The plugin tool that starts the child asks once; that is not the approval under test.
  const detach = peer.onPluginApproval((approval) => {
    void peer.decidePluginApproval(approval, "allow-once").catch(() => undefined);
  });
  let serial = 0;
  const call = async (method: string, params: ControlObject = {}) =>
    parseRpcEnvelope(await client.sendFrame(encodeRpcRequest(method, `iso-${++serial}`, params)));
  const rpc = async (method: string, params: ControlObject = {}) => {
    const response = await call(method, params);
    if (response.kind !== "response" || "error" in response)
      throw new Error(JSON.stringify(response));
    return response.result as ControlObject;
  };
  await rpc("client.profile.select", { profileId: "profile" });
  const review = await rpc("client.plugins.review", {
    artifactPath,
    sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
  });
  await rpc("client.plugins.approve", { reviewId: review["reviewId"] });
  const policy = await call("client.runtime.policy.set", {
    resumeJitterSeconds: 15,
    redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
    childWork: {
      worktreeBase: "",
      branchPrefix: "sypi/child-",
      keepWorktrees: true,
      isolation: true,
      autoApply: false,
      maxRuntimeSeconds: 0,
    },
    childDelegation: {
      delegation: "balanced",
      structured: true,
      maxBackground: 1,
      maxDetached: 0,
      revive: true,
      directorMode: false,
      allowedModels: [],
      maxEffort: "medium",
      isolatedCommands: "ask",
      isolationBackend: "git-worktree",
      ovnfsPath: "",
      roleDirs: [],
    },
  });
  if (policy.kind !== "response" || "error" in policy) throw new Error(JSON.stringify(policy));

  /** Sends `text`, and returns the command approval it raises together with the run's end. */
  async function send(text: string) {
    const opened = await rpc("client.runtime.open");
    const sequenceId = `submission-${++serial}`;
    const pending = notification(client, "runtime.command.approval.pending", () => true, 15_000);
    const terminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => (notice.params as ControlObject)["submissionId"] === sequenceId,
      20_000,
    );
    const admitted = await rpc("client.session.submit", {
      sequenceId,
      selectionRevision: opened["selectionRevision"],
      payload: { text },
    });
    expect(admitted["status"], JSON.stringify(admitted)).toBe("admitted");
    const raised = (await pending).params as ControlObject;
    const bindings = raised["bindings"] as ControlObject;
    const target = {
      approvalId: raised["approvalId"],
      callId: raised["callId"],
      execution: raised["execution"],
      binding: bindings["decision"],
    } as ControlObject;
    return { raised, target, terminal };
  }
  return {
    peer,
    call,
    rpc,
    send,
    workspaceDirectory,
    setChildCommand: (name: string) => {
      childCommand = name;
    },
    close: async () => {
      detach();
      await client.close();
      await app.close();
      await plugin.close();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const sessionAllow = async (
  call: (method: string, params: ControlObject) => Promise<unknown>,
  target: ControlObject,
  offers: ControlObject,
) =>
  call("client.command.approval.session", {
    target,
    offerId: offers["defaultOfferId"],
    revision: offers["revision"],
    expectedEpoch: offers["epoch"],
    highRiskConfirmed: false,
  });

it("an isolated agent's command approval reaches the client, runs once in the copy, and is never allowed for the session", async () => {
  const f = await fixture();
  try {
    // An isolated child asks to run a command in its own copy.
    f.setChildCommand("allowed");
    const asked = await f.send("Use isolated child");
    expect(asked.raised).not.toHaveProperty("isolatedRoot");
    // The client's own strict decoder accepts what the runtime holds for the client.
    const state = await f.peer.getCommandState();
    expect(state.pendingApproval?.approvalId).toBe(asked.target["approvalId"]);
    expect(state.pendingApproval).not.toHaveProperty("isolatedRoot");

    const offers = await f.rpc("client.command.approval.offers.get", { target: asked.target });
    expect(offers["persistentUnavailableReason"]).toMatch(/always ask/u);
    const refused = await sessionAllow(f.call, asked.target, offers);
    expect(refused).toMatchObject({ kind: "response", error: { code: -32007 } });
    // Refused for the session, it is still waiting and answers once.
    expect((await f.peer.getCommandState()).pendingApproval?.approvalId).toBe(
      asked.target["approvalId"],
    );
    await f.rpc("client.command.approval.decide", { target: asked.target, decision: "allow-once" });
    expect(await asked.terminal).toMatchObject({ params: { status: "completed" } });

    const copy = (asked.raised["action"] as ControlObject)["cwd"] as string;
    expect(copy).not.toBe(f.workspaceDirectory);
    expect(readFileSync(join(copy, "allowed.txt"), "utf8")).toBe("ran");
    expect(existsSync(join(f.workspaceDirectory, "allowed.txt"))).toBe(false);

    // A denied command does not run.
    f.setChildCommand("denied");
    const second = await f.send("Use isolated child");
    await f.rpc("client.command.approval.decide", { target: second.target, decision: "deny" });
    expect(await second.terminal).toMatchObject({ params: { status: "completed" } });
    const secondCopy = (second.raised["action"] as ControlObject)["cwd"] as string;
    expect(existsSync(join(secondCopy, "denied.txt"))).toBe(false);

    // Control: the same route is allowed for a command in the workspace itself.
    const own = await f.send("Run directly");
    const ownOffers = await f.rpc("client.command.approval.offers.get", { target: own.target });
    expect(ownOffers["persistentUnavailableReason"]).toBeNull();
    const allowed = await sessionAllow(f.call, own.target, ownOffers);
    expect(allowed).toMatchObject({ kind: "response" });
    expect(allowed).not.toHaveProperty("error");
    expect(await own.terminal).toMatchObject({ params: { status: "completed" } });
    expect(readFileSync(join(f.workspaceDirectory, "direct.txt"), "utf8")).toBe("ran");
  } finally {
    await f.close();
  }
}, 60_000);
