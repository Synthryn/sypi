import { builtArtifact } from "../../../tests/helpers/built-artifact.ts";
import { version } from "../../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeSnapshot } from "../../../packages/runtime/src/service/application/types.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-projection.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { notification } from "../../../tests/helpers/service-provider-rpc.ts";
import { makeRepo, sh, write } from "../../../tests/helpers/git-repo.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const PROPOSAL = { type: "feat", scope: "files", subject: "update a and add b", body: "Because." };
const SPLIT = {
  commits: [
    { type: "feat", subject: "add d", units: ["u1"] },
    { type: "fix", scope: "a", subject: "rewrite a", units: ["u0"] },
  ],
};

function reply(block: ControlObject): Response {
  const events = [
    {
      type: "message_start",
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        model: "fixture",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: block["type"] === "text" ? { type: "text", text: "" } : block,
    },
    ...(block["type"] === "text"
      ? [
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: block["text"] },
          },
        ]
      : []),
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
    events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    {
      headers: { "content-type": "text/event-stream" },
    },
  );
}
const sourceOf = (tool: string) => ({
  origin: "local:sypi-git",
  packageId: "git",
  contributionId: tool,
});
const TOOLS = [
  "git.status",
  "git.diff",
  "git.log",
  "git.show",
  "git.blame",
  "git.branch",
  "git.ref",
];

it("installs, lets the model read the repo, stages a checklist, previews and commits only on approval, hooks included", async () => {
  const repo = makeRepo();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-git-app-")));
  const stateDirectory = join(root, "state");
  write(repo.root, "a.txt", "one\nTWO\nthree\n");
  write(repo.root, "b.txt", "new file\n");
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory: repo.root }).create(
      {
        id: "git-profile",
        displayName: "Git",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
          pluginConfiguration: {
            local: { hostSelections: { loop: { kind: "core" }, tools: TOOLS.map(sourceOf) } },
          },
        },
      },
      [],
    ),
  ).toEqual([]);
  const artifact = builtArtifact(join(packageRoot, `sypi-git-${version()}.tgz`));
  const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
  const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke");
  const requests: string[] = [];
  let app: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let detach: (() => Promise<void>) | undefined;
  let detachApproval: (() => void) | undefined;
  let serial = 0;
  try {
    app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: repo.root,
      provider: {
        kind: "messages",
        label: "Fixture",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "fixture", apiKey: "synthetic", model: "fixture" },
        maxOutputTokens: 512,
        fetcher: async (_url: unknown, init?: RequestInit) => {
          const body = JSON.parse(init?.body as string) as {
            tools: { name: string; description: string }[];
            messages: unknown;
          };
          const text = JSON.stringify(body.messages);
          requests.push(text);
          if (text.includes("Inspect the repository") && !text.includes("tool_result")) {
            const tool = body.tools.find((entry) =>
              entry.description.includes("repository status"),
            );
            if (!tool) throw new Error("git.status was not offered to the model");
            return reply({ type: "tool_use", id: "status-call", name: tool.name, input: {} });
          }
          if (text.includes("Split the working-tree changes"))
            return reply({ type: "text", text: JSON.stringify(SPLIT) });
          return reply({
            type: "text",
            text: text.includes("Conventional Commit") ? JSON.stringify(PROPOSAL) : "Done",
          });
        },
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "git-user",
    });
    const active = connection;
    const rpc = async (method: string, params: ControlObject = {}) => {
      const response = parseRpcEnvelope(
        await active.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
      );
      if (response.kind !== "response" || !("result" in response))
        throw new Error(JSON.stringify(response));
      return response.result as ControlObject;
    };
    await rpc("client.profile.select", { profileId: "git-profile" });
    const profilePeer = createRemoteProfilePeer(active);
    await profilePeer.openProfileEditor("git-profile");
    const guard = profilePeer.getProfileEditorState("git-profile")?.guard;
    if (!guard) throw new Error("Missing profile draft guard");
    await profilePeer.discardProfileEditor("git-profile", guard);
    const approvals: unknown[] = [];
    detachApproval = profilePeer.onPluginApproval((approval) => {
      approvals.push(approval);
      void profilePeer.decidePluginApproval(approval, "allow-once");
    });
    const peer = createPluginClient(connection, portableContributionMode);
    const attach = async () => {
      const opened = (await rpc("client.runtime.open")) as unknown as PrivateRuntimeSnapshot;
      const replay = replayEventProjection(new TextEncoder().encode(opened.frame), []);
      if (replay.status !== "applied") throw new Error("Invalid runtime snapshot");
      detach = await peer.subscribeContributions(
        { attachmentId: "git-panel", identity: replay.projection.identity, afterCursor: "0" },
        () => {},
        (error) => {
          throw error;
        },
      );
    };
    await attach();
    const review = await peer.reviewPlugin(artifact, digest);
    expect(review.binding.manifest.requestedCapabilities).toEqual([
      "presentation.publish",
      "model.submit",
      "model.background",
    ]);
    expect(review.binding.manifest.tools.map((tool) => tool.contributionId)).toEqual(TOOLS);
    await detach?.();
    detach = undefined;
    expect(
      (await rpc("client.plugins.approve", { reviewId: review.reviewId }))["packages"],
    ).toMatchObject([{ state: "active" }]);
    await attach();

    const opened = await rpc("client.runtime.open");
    const sequenceId = "inspect";
    const terminal = notification(
      active,
      "runtime.session.terminal",
      (notice) => (notice.params as ControlObject)["submissionId"] === sequenceId,
    );
    await rpc("client.session.submit", {
      sequenceId,
      selectionRevision: opened["selectionRevision"],
      payload: { text: "Inspect the repository" },
    });
    expect(await terminal).toMatchObject({ params: { status: "completed" } });
    expect(approvals).toHaveLength(1);
    const toolResult = requests.find((text) => text.includes("tool_result")) ?? "";
    expect(toolResult).toContain("## main");
    expect(toolResult).toContain("M a.txt");
    expect(toolResult).toContain("?? b.txt");

    let operationId: string | undefined;
    const snapshot = async () =>
      JSON.stringify((await peer.contributionSnapshot("git-panel")).snapshot);
    const command = async (name = "commit") => {
      const current = await peer.contributionSnapshot("git-panel");
      const record = current.snapshot.records.find(
        (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === name,
      );
      if (!record) throw new Error("commit command missing");
      const before = calls.mock.results.length;
      const admitted = await peer.invokePluginCommand({
        attachmentId: "git-panel",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: "git-profile",
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `commit-${++serial}`,
        arguments: null,
      });
      expect(admitted).toMatchObject({ status: "admitted" });
      operationId = admitted.operationId;
      await calls.mock.results[before]?.value;
      return snapshot();
    };
    const act = async (
      nodeId: string,
      value: Parameters<typeof peer.pluginViewAction>[0]["value"] = { kind: "press" },
    ) => {
      const current = await peer.contributionSnapshot("git-panel");
      const binding = current.viewBindings.find(
        (entry) => entry.scope.viewId === "commit" && entry.target.operationId === operationId,
      );
      const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
      if (!binding || !handle) throw new Error(`Missing action ${nodeId}`);
      await peer.pluginViewAction({
        attachmentId: "git-panel",
        target: binding.target,
        execution: binding.execution,
        scope: binding.scope,
        nodeId,
        ...handle,
        value,
      });
      return snapshot();
    };
    const commits = () => Number(sh(repo.root, "rev-list", "--count", "HEAD").trim());
    const staged = () =>
      sh(repo.root, "diff", "--cached", "--name-only").trim().split("\n").filter(Boolean);

    // Nothing staged: a checklist, tracked changes pre-selected, untracked not.
    const checklist = await command();
    expect(checklist).toContain("a.txt  (modified)");
    expect(checklist).toContain("b.txt  (untracked)");
    expect(requests.some((text) => text.includes("Conventional Commit"))).toBe(false);
    expect(await act("f1", { kind: "choice", optionId: "stage" })).toContain("b.txt  (untracked)");
    expect(await act("f1", { kind: "choice", optionId: "skip" })).toContain("Stage selected");
    expect(await act("stage")).toContain("Staged 1 file. Run /commit again");
    expect(staged()).toEqual(["a.txt"]);

    // Staged: the model proposes; the preview carries the editable message; nothing committed yet.
    const preview = await command();
    expect(preview).toContain("feat(files): update a and add b");
    expect(preview).toContain("Commit message");
    expect(preview).toContain("M  a.txt");
    const prompt = requests.at(-1) ?? "";
    expect(prompt).toContain("+TWO");
    expect(prompt).not.toContain("new file");
    expect(commits()).toBe(1);

    // The index moving after the preview refuses the commit.
    sh(repo.root, "add", "b.txt");
    expect(await act("commit")).toContain("staged changes changed after the preview");
    expect(commits()).toBe(1);

    // A refusing hook shows its output and keeps the preview; the edited message is used once it passes.
    await command();
    expect(await act("message", { kind: "input", text: "fix: edited by the user" })).toContain(
      "fix: edited by the user",
    );
    const hook = join(repo.root, ".git/hooks/pre-commit");
    writeFileSync(hook, "#!/bin/sh\necho 'lint failed: no tabs please' >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    const failed = await act("commit");
    expect(failed).toContain("lint failed: no tabs please");
    expect(failed).toContain("nothing was committed");
    expect(commits()).toBe(1);
    rmSync(hook);
    expect(await act("commit")).toContain("Committed");
    expect(commits()).toBe(2);
    expect(sh(repo.root, "log", "-1", "--format=%s")).toBe("fix: edited by the user\n");
    expect(sh(repo.root, "show", "--name-only", "--format=", "HEAD").trim().split("\n")).toEqual([
      "a.txt",
      "b.txt",
    ]);
    expect(existsSync(join(repo.root, "b.txt"))).toBe(true);

    expect(await command()).toContain("Nothing to commit");
    write(repo.root, "a.txt", "changed again\n");
    sh(repo.root, "add", "a.txt");
    await command();
    expect(await act("discard")).toContain("nothing was committed");
    expect(commits()).toBe(2);
    expect(staged()).toEqual(["a.txt"]);

    // Split: the model proposes two commits for staged + untracked work; only Commit all writes history.
    write(repo.root, "d.txt", "dee\n");
    const plan = await command("commit-split");
    expect(plan).toContain("Commit 1 of 2");
    expect(plan).toContain("feat: add d");
    expect(plan).toContain("fix(a): rewrite a");
    expect(requests.at(-1)).toContain("+dee");
    expect(commits()).toBe(2);
    expect(await act("a1", { kind: "choice", optionId: "up" })).toContain(
      "Commit 1 of 2: 1 change  +1 -3  a.txt",
    );
    expect(await act("m0", { kind: "input", text: "wip" })).toContain("wip");
    expect(await act("commitall")).toContain("not a Conventional Commit header");
    expect(commits()).toBe(2);
    expect(staged()).toEqual(["a.txt"]);
    await act("m0", { kind: "input", text: "fix(a): rewrite a first" });
    expect(await act("commitall")).toContain("Committed 2 commits");
    expect(commits()).toBe(4);
    expect(sh(repo.root, "log", "-2", "--format=%s").trim().split("\n")).toEqual([
      "feat: add d",
      "fix(a): rewrite a first",
    ]);
    expect(sh(repo.root, "status", "--porcelain")).toBe("");
  } finally {
    calls.mockRestore();
    detachApproval?.();
    await detach?.();
    await connection?.close();
    await app?.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
    repo.remove();
  }
});
