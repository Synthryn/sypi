import { version } from "../../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { createSync, extractSync, listSync } from "tar";
import { startPrivateRuntimeApplication } from "../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../packages/protocol/src/rpc-envelope.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { tools } from "../host/declarations.ts";
import { parseMemoryPanel } from "../../../apps/sypi/src/runtime/memory-panel.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-projection.ts";
import { PluginCommandDispatcher } from "../../../packages/runtime/src/plugins/dispatch.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const artifactPath = join(packageRoot, `sypi-memory-${version()}.tgz`);
const digest = (path: string) =>
  `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;

it("packed core excludes optional memory code, schemas and dependencies", () => {
  const names: string[] = [];
  listSync({
    file: resolve(packageRoot, `../../.cache/package/synthryn-sypi-${version()}.tgz`),
    onEntry: (entry) => {
      names.push(entry.path);
    },
  });
  expect(names.some((name) => /(?:plugins\/memory|sypi-memory|@sypi\/memory)/u.test(name))).toBe(
    false,
  );
  expect(names.some((name) => name.endsWith("agent/messages-file-turn.js"))).toBe(true);
  const manifest = JSON.parse(readFileSync(join(packageRoot, "sypi-plugin.json"), "utf8"));
  expect(manifest.tools).toEqual(tools);
  expect(manifest.dependencies).toEqual([]);
  // The installed-tools test runs the ignored packed artifact; a stale pack fails there opaquely.
  const packed: string[] = [];
  listSync({
    file: artifactPath,
    onEntry: (entry) => {
      if (entry.path === "sypi-plugin.json") packed.push(entry.text());
    },
  });
  expect(
    JSON.parse(packed.join("")),
    `sypi-memory-${version()}.tgz is stale: run \`pnpm --dir plugins/memory run build && pnpm --dir plugins/memory run pack\``,
  ).toEqual(manifest);
  expect(manifest.requestedCapabilities).toEqual([
    "state.read",
    "state.write",
    "presentation.publish",
    "child.delegate",
    "child.roles",
    "child.start",
    "child.await",
    "model.background",
    "session.read",
    "workspace.write",
  ]);
});

/** A started application with the package's four profiles; `close` removes all of it. */
interface Call {
  readonly name: string;
  readonly input: unknown;
}

async function memoryApp() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-memory-app-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  for (const profileId of ["a", "b", "envelopes", "unselected"])
    expect(
      store.create(
        {
          id: profileId,
          displayName: profileId,
          revision: "initial",
          sections: {
            authReferences: {
              local: { credentialReference: "credential", modelReference: "model" },
            },
            pluginConfiguration: {
              local: {
                hostSelections: {
                  loop: { kind: "core" },
                  tools:
                    profileId === "unselected"
                      ? []
                      : tools.map((tool) => ({
                          origin: "local:sypi-memory",
                          packageId: "memory",
                          contributionId: tool.contributionId,
                        })),
                },
                // Auto-retain (on by default) would save notes of its own into the counted listing.
                hostSettings: [
                  {
                    origin: "local:sypi-memory",
                    packageId: "memory",
                    value: { autoRetain: false },
                  },
                ],
              },
            },
          },
        },
        [],
      ),
    ).toEqual([]);
  let next: readonly Call[] = [];
  let round = 0;
  const bodies: ControlObject[] = [];
  const options = {
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "messages" as const,
      label: "Offline memory",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
      maxOutputTokens: 64,
      fetcher: async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as ControlObject;
        bodies.push(body);
        const calls = round++ === 0 ? next : [];
        const uses = calls.map(({ name, input }, index) => {
          const selected = (body["tools"] as ControlObject[]).find(
            (tool) =>
              tool["description"] ===
              tools.find((entry) => entry.contributionId === name)?.description,
          );
          if (!selected) throw new Error(`Missing selected memory tool ${name}`);
          return [
            {
              type: "content_block_start",
              index,
              content_block: {
                type: "tool_use",
                id: `memory-call-${index}`,
                name: selected["name"],
                input: {},
              },
            },
            {
              type: "content_block_delta",
              index,
              delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
            },
            { type: "content_block_stop", index },
          ];
        });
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
          ...(uses.length > 0
            ? uses.flat()
            : // A reply with words, so the empty-reply nudge does not ask again.
              [
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: { type: "text", text: "" },
                },
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "text_delta", text: "Done." },
                },
                { type: "content_block_stop", index: 0 },
              ]),
          {
            type: "message_delta",
            delta: { stop_reason: uses.length > 0 ? "tool_use" : "end_turn", stop_sequence: null },
            usage: { output_tokens: 1 },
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
  };
  let app = await startPrivateRuntimeApplication(options);
  let client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  let peer = createRemoteProfilePeer(client);
  let plugins = createPluginClient(client, portableContributionMode);
  let serial = 0;
  const approvals: string[] = [];
  let deny = false;
  const listen = () =>
    peer.onPluginApproval((approval) => {
      approvals.push(approval.selector.targetId);
      void peer.decidePluginApproval(approval, deny ? "deny" : "allow-once");
    });
  let detach = listen();
  const rpc = async (method: string, params: ControlObject) => {
    const result = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
    );
    if (result.kind !== "response" || "error" in result) throw new Error(JSON.stringify(result));
    return result.result as ControlObject;
  };
  /** One real model turn that makes every one of `calls`; returns their results in order. */
  const turns = async (calls: readonly Call[]) => {
    next = calls;
    round = 0;
    bodies.length = 0;
    const opened = await rpc("client.runtime.open", {});
    const { promise: terminal, resolve: resolveTerminal } =
      Promise.withResolvers<Extract<RpcEnvelope, { kind: "notification" }>>();
    const unsubscribe = client.onFrame((frame) => {
      const parsed = parseRpcEnvelope(frame);
      if (parsed.kind === "notification" && parsed.method === "runtime.session.terminal")
        resolveTerminal(parsed);
    });
    let settled: Extract<RpcEnvelope, { kind: "notification" }>;
    try {
      await rpc("client.session.submit", {
        sequenceId: `turn-${++serial}`,
        selectionRevision: opened["selectionRevision"],
        payload: { text: "Use the requested memory tool" },
      });
      settled = await terminal;
    } finally {
      unsubscribe();
    }
    expect(
      settled,
      JSON.stringify({ calls: calls.map(({ name }) => name), serial, settled }, (key, value) =>
        key === "snapshot" ? undefined : value,
      ),
    ).toMatchObject({
      params: { status: "completed" },
    });
    const messages = bodies.at(-1)?.["messages"] as ControlObject[];
    const blocks = messages.flatMap((message) =>
      Array.isArray(message["content"]) ? message["content"] : [],
    ) as ControlObject[];
    return calls.map((_call, index) => {
      const result = blocks.findLast(
        (block) =>
          block["type"] === "tool_result" && block["tool_use_id"] === `memory-call-${index}`,
      );
      if (!result) throw new Error(`Missing tool result: ${JSON.stringify(bodies)}`);
      const output = JSON.parse(result["content"] as string);
      expect(result["is_error"] === true, JSON.stringify(output)).toBe(deny);
      return deny ? undefined : JSON.parse(output.value.result);
    });
  };
  const turn = async (name?: string, input?: unknown) =>
    (await turns(name ? [{ name, input }] : []))[0];
  const install = async (path = artifactPath) => {
    const review = await rpc("client.plugins.review", { artifactPath: path, sha256: digest(path) });
    const approved = await plugins.approvePlugin(review["reviewId"] as string);
    expect(
      approved.packages.map(({ update }) => update?.state),
      JSON.stringify(approved),
    ).not.toContain("refused");
    expect(
      approved.packages.map(({ state }) => state),
      JSON.stringify(approved),
    ).not.toContain("failed");
  };
  const restart = async () => {
    detach();
    await client.close();
    await app.close();
    app = await startPrivateRuntimeApplication(options);
    client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    peer = createRemoteProfilePeer(client);
    plugins = createPluginClient(client, portableContributionMode);
    detach = listen();
  };
  const close = async () => {
    detach();
    await client.close();
    await app.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  };
  const write = async (id: string, text: string, source: string) =>
    expect(await turn("memory.write", { id, text, source })).toMatchObject({ kind: "written", id });
  const writeAll = async (ids: readonly string[], text: string, source: string) =>
    expect(
      await turns(ids.map((id) => ({ name: "memory.write", input: { id, text, source } }))),
    ).toMatchObject(ids.map((id) => ({ kind: "written", id })));
  await peer.openWorkspace();
  return {
    turns,
    writeAll,
    root,
    bodies,
    approvals,
    turn,
    write,
    rpc,
    install,
    restart,
    close,
    deny: (value: boolean) => (deny = value),
    get peer() {
      return peer;
    },
    get plugins() {
      return plugins;
    },
    get client() {
      return client;
    },
  };
}

type MemoryApp = Awaited<ReturnType<typeof memoryApp>>;

/** Runs one scenario in its own application; each scenario is a chain of real model turns. */
async function withMemory(run: (memory: MemoryApp) => Promise<void>) {
  const memory = await memoryApp();
  try {
    await run(memory);
  } finally {
    await memory.close();
  }
}

it(
  "installed memory tools exist only for a profile that selects them and after consent",
  () =>
    withMemory(async (memory) => {
      const { peer, turn, bodies, install, approvals, deny } = memory;
      await peer.selectProfile("a");
      await turn();
      expect(JSON.stringify(bodies)).not.toContain("Store or replace profile memory");
      await install();
      await peer.selectProfile("unselected");
      await turn();
      expect(JSON.stringify(bodies)).not.toContain("Store or replace profile memory");
      await peer.selectProfile("a");
      deny(true);
      await turn("memory.write", { id: "favorite", text: "denied", source: "source" });
      deny(false);
      expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
        value: { record: null },
      });
      expect(
        await turn("memory.write", { id: "favorite", text: "green tea", source: "preference" }),
      ).toMatchObject({ kind: "written", id: "favorite" });
      const read = await turn("memory.read", { id: "favorite" });
      expect(read.value.record).toMatchObject({
        text: "green tea",
        source: { label: "preference" },
        writtenBy: { packageDigest: digest(artifactPath) },
      });
      expect(await turn("memory.search", { query: "tea", limit: 8 })).toMatchObject({
        value: { records: [{ id: "favorite" }] },
      });
      expect(await turn("memory.delete", { id: "favorite" })).toMatchObject({ existed: true });
      expect(new Set(approvals)).toEqual(
        new Set(["memory.write", "memory.read", "memory.search", "memory.delete"]),
      );
    }),
  90_000,
);

it(
  "installed memory tools refuse or keep escaped records within the result envelope",
  () =>
    withMemory(async (memory) => {
      const { peer, turn, install } = memory;
      await peer.selectProfile("envelopes");
      await install();
      const escaped = '"'.repeat(8192);
      expect(
        JSON.stringify(
          await turn("memory.write", {
            id: "escaped",
            text: escaped,
            source: "escaped regression",
          }),
        ),
      ).toContain("read/search result envelope");
      expect(await turn("memory.read", { id: "escaped" })).toMatchObject({
        value: { record: null },
      });
      const escapedControl = '"'.repeat(4000);
      expect(
        await turn("memory.write", {
          id: "escaped",
          text: escapedControl,
          source: "escaped regression",
        }),
      ).toMatchObject({ kind: "written" });
      expect(await turn("memory.read", { id: "escaped" })).toMatchObject({
        value: { record: { text: escapedControl } },
      });
      expect(await turn("memory.search", { query: "escaped regression", limit: 1 })).toMatchObject({
        value: { records: [{ text: escapedControl }] },
      });
      expect(await turn("memory.delete", { id: "escaped" })).toMatchObject({ existed: true });
    }),
  90_000,
);

it(
  "the installed memory panel lists, deletes and updates memories by command",
  () =>
    withMemory(async (memory) => {
      const { peer, plugins, client, rpc, turn, write, writeAll, install } = memory;
      await peer.selectProfile("envelopes");
      await install();
      await write("favorite", "green tea", "preference");
      const large = ["large-a", "large-b", "large-c", "large-d", "large-e", "large-f"];
      await writeAll(large, "x".repeat(6000), "large search");
      const opened = await rpc("client.runtime.open", {});
      const replay = replayEventProjection(new TextEncoder().encode(opened["frame"] as string), []);
      if (replay.status !== "applied") throw new Error("Invalid application snapshot");
      const { promise: panel, resolve: loaded } = Promise.withResolvers<void>();
      const shows = (replacement: Awaited<ReturnType<typeof plugins.contributionSnapshot>>) => {
        if (
          replacement.snapshot.deliveries.some(({ delivery }) =>
            JSON.stringify(delivery).includes("green tea"),
          )
        )
          loaded();
      };
      let failed: unknown;
      const repairs: string[] = [];
      // A registry plus panel past one frame is announced stale, not repaired; the client re-reads
      // the paged snapshot under the same subscription and hands it to the listener.
      let stale = 0;
      const heard = client.onFrame((frame) => {
        if (new TextDecoder().decode(frame).includes('"method":"runtime.contributions.stale"'))
          stale++;
      });
      const reread = async () => {
        try {
          shows(await plugins.contributionSnapshot("memory-panel"));
        } catch (error) {
          failed = error;
          loaded();
        }
      };
      const unsubscribe = await plugins.subscribeContributions(
        { attachmentId: "memory-panel", identity: replay.projection.identity, afterCursor: "0" },
        shows,
        (error) => {
          repairs.push(String(error));
          void reread();
        },
      );
      const invoked = vi.spyOn(PluginCommandDispatcher.prototype, "invoke");
      try {
        const snapshot = await plugins.contributionSnapshot("memory-panel");
        const list = snapshot.snapshot.records.find(
          ({ descriptor }) => descriptor.contributionId === "memory-list",
        );
        if (!list) throw new Error("Memory list command missing");
        expect(
          await plugins.invokePluginCommand({
            attachmentId: "memory-panel",
            command: { registrationId: list.registrationId, expectedRevision: list.revision },
            profileId: "envelopes",
            expectedConfigRevision: snapshot.snapshot.configRevision,
            submissionId: "memory-list",
            arguments: null,
          }),
        ).toMatchObject({ status: "admitted" });
        await panel;
        if (failed) throw failed;
        expect(stale).toBeGreaterThan(0);
        expect(repairs).toEqual([]);
        expect(await invoked.mock.results.at(-1)?.value.completed).toMatchObject({
          status: "completed",
        });
        expect(
          JSON.stringify((await plugins.contributionSnapshot("memory-panel")).snapshot.deliveries),
        ).not.toContain("Written by:");
        // The delivery envelope names its operation in `target`; the panel's own text must not.
        expect(
          JSON.stringify(
            (await plugins.contributionSnapshot("memory-panel")).snapshot.deliveries,
            (key, value: unknown) => (key === "target" ? undefined : value),
          ),
        ).not.toContain("operationId");
        expect(
          JSON.stringify((await plugins.contributionSnapshot("memory-panel")).snapshot.deliveries),
        ).toMatch(/Saved \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/u);
        expect(
          JSON.stringify((await plugins.contributionSnapshot("memory-panel")).snapshot.deliveries),
        ).toContain("Showing 7 of 7 memories");
        expect(
          await turn("memory.write", { id: "temporary", text: "discard", source: "command test" }),
        ).toMatchObject({ kind: "written" });
        const remove = snapshot.snapshot.records.find(
          ({ descriptor }) => descriptor.contributionId === "memory-delete",
        );
        if (!remove) throw new Error("Memory delete command missing");
        expect(
          await plugins.invokePluginCommand({
            attachmentId: "memory-panel",
            command: { registrationId: remove.registrationId, expectedRevision: remove.revision },
            profileId: "envelopes",
            expectedConfigRevision: snapshot.snapshot.configRevision,
            submissionId: "memory-delete",
            arguments: { text: "temporary" },
          }),
        ).toMatchObject({ status: "admitted" });
        const removed = await invoked.mock.results.at(-1)?.value.completed;
        expect(removed, JSON.stringify(removed)).toMatchObject({ status: "completed" });
        expect(await turn("memory.read", { id: "temporary" })).toMatchObject({
          value: { record: null },
        });
        const listed = (await plugins.contributionSnapshot("memory-panel")).snapshot.deliveries
          .flatMap(({ delivery }) =>
            delivery.kind === "panel" && delivery.view.scope.viewId === "memory"
              ? [delivery.view.root]
              : [],
          )
          .at(-1);
        if (!listed) throw new Error("Memory panel missing");
        const favorite = parseMemoryPanel(listed).find((item) => item.id === "favorite");
        expect(favorite).toMatchObject({ text: "green tea", source: "preference" });
        expect(favorite?.learnedAt).toBeGreaterThan(0);
        const update = snapshot.snapshot.records.find(
          ({ descriptor }) => descriptor.contributionId === "memory-update",
        );
        if (!update) throw new Error("Memory update command missing");
        const updateCall = {
          attachmentId: "memory-panel",
          command: { registrationId: update.registrationId, expectedRevision: update.revision },
          profileId: "envelopes",
          expectedConfigRevision: snapshot.snapshot.configRevision,
          arguments: { id: "favorite", text: "oolong" },
        };
        await expect(
          plugins.invokePluginCommand({
            ...updateCall,
            command: { ...updateCall.command, expectedRevision: "stale-revision" },
            submissionId: "memory-update-stale",
          }),
        ).rejects.toThrow(/./u);
        const beforeUpdate = await turn("memory.read", { id: "favorite" });
        expect(beforeUpdate.value.record).toMatchObject({ text: "green tea" });
        const { writtenAt } = beforeUpdate.value.record.writtenBy;
        // The panel shows the save time to the minute.
        expect(favorite?.learnedAt).toBe(Math.floor(writtenAt / 60000) * 60000);
        expect(
          await plugins.invokePluginCommand({ ...updateCall, submissionId: "memory-update" }),
        ).toMatchObject({ status: "admitted" });
        const updated = await invoked.mock.results.at(-1)?.value.completed;
        expect(updated, JSON.stringify(updated)).toMatchObject({ status: "completed" });
        const afterUpdate = await turn("memory.read", { id: "favorite" });
        expect(afterUpdate.value.record).toMatchObject({
          text: "oolong",
          source: { label: "preference" },
          writtenBy: beforeUpdate.value.record.writtenBy,
        });
      } finally {
        invoked.mockRestore();
        heard();
        await unsubscribe();
      }
    }),
  90_000,
);

it(
  "an installed memory search pages a result larger than one reply and loses nothing",
  () =>
    withMemory(async (memory) => {
      const { peer, turn, turns, write, writeAll, install } = memory;
      await peer.selectProfile("a");
      await install();
      await write("favorite", "green tea", "preference");
      const ids = ["large-a", "large-b", "large-c"];
      await writeAll(ids, "x".repeat(6000), "large search");
      const large = await turn("memory.search", { query: "large search", limit: 32 });
      expect(large.value.more).toBe(true);
      expect(large.value.records.map((record: { id: string }) => record.id)).toEqual([
        "large-a",
        "large-b",
      ]);
      expect(
        large.value.records.every((record: { text: string }) => record.text === "x".repeat(6000)),
      ).toBe(true);
      // A valid bounded result must not fence the process or lose the remaining record.
      expect(await turn("memory.read", { id: "large-c" })).toMatchObject({
        value: { record: { text: "x".repeat(6000) } },
      });
      expect(
        await turns(ids.map((id) => ({ name: "memory.delete", input: { id } }))),
      ).toMatchObject(ids.map(() => ({ existed: true })));
    }),
  90_000,
);

it(
  "the installed memory store refuses a write past its headroom",
  () =>
    withMemory(async (memory) => {
      const { peer, turn, writeAll, install } = memory;
      await peer.selectProfile("b");
      await install();
      await writeAll(
        Array.from({ length: 7 }, (_, index) => `capacity-${index}`),
        "c".repeat(7000),
        "capacity",
      );
      expect(
        JSON.stringify(
          await turn("memory.write", {
            id: "capacity-overflow",
            text: "c".repeat(7000),
            source: "capacity",
          }),
        ),
      ).toContain("headroom");
      expect(await turn("memory.read", { id: "capacity-6" })).toMatchObject({
        value: { record: { text: "c".repeat(7000) } },
      });
      expect(await turn("memory.delete", { id: "capacity-6" })).toMatchObject({ existed: true });
      expect(await turn("memory.read", { id: "capacity-6" })).toMatchObject({
        value: { record: null },
      });
    }),
  90_000,
);

it(
  "installed memories survive a restart, removal with kept data and an update, apart per profile",
  () =>
    withMemory(async (memory) => {
      const { root, turn, write, install, restart } = memory;
      await memory.peer.selectProfile("a");
      await install();
      await write("favorite", "green tea", "preference");
      await restart();
      const { peer, plugins } = memory;
      await peer.selectProfile("a");
      expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
        value: { record: { text: "green tea" } },
      });
      expect(
        await plugins.removePlugin("local:sypi-memory", "memory", "drain", true),
      ).toMatchObject({
        status: "removed",
      });
      await peer.selectProfile("b");
      await install();
      expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
        value: { record: null },
      });
      expect(
        await turn("memory.write", { id: "favorite", text: "coffee", source: "other profile" }),
      ).toMatchObject({ kind: "written" });
      await peer.selectProfile("a");
      await write("large", "f".repeat(6000), "large update");
      const updateDir = join(root, "update");
      mkdirSync(updateDir);
      extractSync({ file: artifactPath, cwd: updateDir });
      writeFileSync(join(updateDir, "README.md"), "Memory package update\n");
      const updated = join(root, "updated.tgz");
      createSync({ file: updated, cwd: updateDir, portable: true, gzip: true }, [
        "package.json",
        "sypi-plugin.json",
        "plugin-manifest.json",
        "README.md",
        "dist/main.js",
      ]);
      await install(updated);
      expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
        value: { record: { text: "green tea" } },
      });
      expect(await turn("memory.read", { id: "large" })).toMatchObject({
        value: { record: { text: "f".repeat(6000) } },
      });
      await peer.selectProfile("b");
      await install(updated);
      expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
        value: { record: { text: "coffee" } },
      });
      await peer.selectProfile("a");
    }),
  90_000,
);

it(
  "removing installed memory drops its tools, and only a purge drops its data",
  () =>
    withMemory(async (memory) => {
      const { peer, plugins, turn, write, install, bodies, approvals } = memory;
      await peer.selectProfile("b");
      await install();
      await write("favorite", "coffee", "other profile");
      await peer.selectProfile("a");
      await install();
      await write("favorite", "green tea", "preference");
      expect(
        await plugins.removePlugin("local:sypi-memory", "memory", "drain", true),
      ).toMatchObject({
        status: "removed",
      });
      await turn();
      expect(JSON.stringify(bodies)).not.toContain("Store or replace profile memory");
      await install();
      expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
        value: { record: { text: "green tea" } },
      });
      expect(await turn("memory.delete", { id: "favorite" })).toMatchObject({
        kind: "deleted",
        existed: true,
      });
      expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
        value: { record: null },
      });
      expect(approvals).toContain("memory.delete");
      expect(
        await turn("memory.write", { id: "purge", text: "remove this data", source: "purge test" }),
      ).toMatchObject({ kind: "written" });
      expect(
        await plugins.removePlugin("local:sypi-memory", "memory", "drain", true, true),
      ).toMatchObject({ status: "removed" });
      await install();
      expect(await turn("memory.read", { id: "purge" })).toMatchObject({
        value: { record: null },
      });
      expect(
        await plugins.removePlugin("local:sypi-memory", "memory", "drain", true),
      ).toMatchObject({
        status: "removed",
      });
      await peer.selectProfile("b");
      await install();
      expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
        value: { record: null },
      });
    }),
  90_000,
);
