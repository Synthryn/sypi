import {
  DEFAULT_SESSION_CATALOG_QUERY,
  type SessionCatalogPage,
} from "../packages/protocol/src/session-catalog.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { renderView } from "../tests/helpers/react-view.ts";
import { startPrivateRuntimeApplication } from "../packages/runtime/src/service/application.ts";
import { openPrivateProfileStore } from "../packages/runtime/src/profiles/private-store.ts";
import { connectPrivateLocalService } from "../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../packages/client/src/remote-profile-peer.ts";
import { createPluginClient } from "../packages/client/src/plugin-client.ts";
import { portableContributionMode } from "../packages/runtime/src/plugins/runtime.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../packages/protocol/src/session-contract.ts";
import { runPrivateNativeApplication } from "../apps/tui/src/main.tsx";
import { createRecordedSessionLibrary } from "../apps/tui/src/sessions/library.tsx";
import { object, result } from "../tests/helpers/service-provider-rpc.ts";
import { enterNativeWorkspace, waitForNativeWorkspace } from "../tests/helpers/native-workspace.ts";
import { createNativeJourney } from "../tests/helpers/native-journey.ts";

// Explicit benchmark inputs keep persistent fixtures out of the user's real workspace.
const directory = process.env["SYPI_PERF_STATE"];
assert.ok(directory && directory.startsWith("/"), "SYPI_PERF_STATE must be absolute");
const root = realpathSync(directory);
const selected = process.env["SYPI_PERF_PACKAGES"] === "selected";
const presentation = process.env["SYPI_PERF_PRESENTATION"] === "minimal" ? "minimal" : "full";
const phase = process.env["SYPI_PERF_PHASE"] ?? "measure";
const detachRenderer = process.env["SYPI_PERF_RENDERER"] === "detached";
const records: Record<string, unknown>[] = [];
const record = (metric: string, value: unknown) => {
  records.push({ metric, value });
  process.stdout.write(`${JSON.stringify({ type: "sypi.performance.metric", metric, value })}\n`);
};
const chunk = (delta: object, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
let behavior: "stream" | "approval" | "complete" = "complete";
let awaitingReadResult = false;
let readResultVerified = false;
let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
let fetchStarted = 0;
let firstBytes = 0;
let providerAborted = 0;
let providerCompleted = 0;
const encoder = new TextEncoder();
const provider = {
  kind: "chat-completions" as const,
  label: "Offline performance fixture",
  credentialReference: "performance-fixture",
  modelReference: "performance-fixture",
  selection: { accountId: "fixture", apiKey: "offline-only", model: "fixture" },
  fetcher: async (_input: unknown, init?: RequestInit) => {
    fetchStarted = performance.now();
    if (awaitingReadResult) {
      const body = init?.body;
      assert.ok(typeof body === "string", "read continuation must contain a request body");
      const request = object(JSON.parse(body));
      assert.ok(Array.isArray(request["messages"]));
      const message = object(request["messages"].at(-1));
      assert.equal(message["role"], "tool");
      assert.equal(message["tool_call_id"], "read-fixture");
      const content = message["content"];
      assert.ok(typeof content === "string");
      const output = object(JSON.parse(content));
      assert.equal(output["status"], "completed");
      assert.equal(output["operation"], "read");
      assert.equal(output["text"], "benchmark retained read\n");
      awaitingReadResult = false;
      readResultVerified = true;
    }
    const stream = new ReadableStream<Uint8Array>({
      start(next) {
        controller = next;
        firstBytes = performance.now();
        if (behavior === "stream") {
          next.enqueue(encoder.encode(chunk({ role: "assistant", content: "Streaming fixture" })));
          init?.signal?.addEventListener(
            "abort",
            () => {
              providerAborted = performance.now();
              try {
                next.error(new DOMException("Cancelled", "AbortError"));
              } catch {
                /* already closed */
              }
            },
            { once: true },
          );
        } else if (behavior === "approval") {
          behavior = "complete";
          awaitingReadResult = true;
          next.enqueue(
            encoder.encode(
              chunk(
                {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "read-fixture",
                      type: "function",
                      function: { name: "read", arguments: JSON.stringify({ path: "notes.txt" }) },
                    },
                  ],
                },
                "tool_calls",
              ) + "data: [DONE]\n\n",
            ),
          );
          next.close();
        } else {
          next.enqueue(
            encoder.encode(
              chunk({ role: "assistant", content: "Recorded benchmark needle." }, "stop") +
                "data: [DONE]\n\n",
            ),
          );
          next.close();
          providerCompleted = performance.now();
        }
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  },
};

function census() {
  const output = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,rss=,%cpu=,time=,comm="], {
    encoding: "utf8",
    timeout: 2000,
  });
  const rows = output
    .trim()
    .split("\n")
    .map((line) => {
      const parts = line.trim().split(/\s+/u);
      return {
        pid: Number(parts[0]),
        ppid: Number(parts[1]),
        rssKiB: Number(parts[2]),
        cpuPercent: Number(parts[3]),
        cpuTime: parts[4],
        command: parts.slice(5).join(" "),
      };
    });
  const pids = new Set([process.pid]);
  for (let size = -1; size !== pids.size;) {
    size = pids.size;
    for (const row of rows) if (pids.has(row.ppid)) pids.add(row.pid);
  }
  // Exclude only the observer, never direct plugin-host children.
  const processes = rows.filter((row) => pids.has(row.pid) && row.command !== "/bin/ps");
  return {
    processes,
    rssKiB: processes.reduce((sum, row) => sum + row.rssKiB, 0),
    cpuPercent: processes.reduce((sum, row) => sum + row.cpuPercent, 0),
  };
}

await test(
  "native performance sample retains real runtime and input outcomes",
  { timeout: 110000 },
  async () => {
    const start = performance.now();
    const cpu = process.cpuUsage();
    mkdirSync(join(root, "workspace"), { recursive: true });
    mkdirSync(join(root, "state"), { recursive: true, mode: 0o700 });
    writeFileSync(join(root, "workspace", "notes.txt"), "benchmark retained read\n");
    const app = await startPrivateRuntimeApplication({
      stateDirectory: join(root, "state"),
      workspaceDirectory: join(root, "workspace"),
      provider,
      grants: [{ id: "fixture-files", directory: ".", operations: ["read"] }],
    });
    record("runtimeStartMs", performance.now() - start);
    const runtimeReady = performance.now();
    const connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    record("clientConnectMs", performance.now() - runtimeReady);
    assert.ok(typeof peer.pageSessionCatalog === "function");
    assert.ok(typeof peer.updateSessionMetadata === "function");
    assert.ok(typeof peer.searchRecordedMessages === "function");
    assert.ok(typeof peer.mutateQueue === "function");
    const mutateQueue = peer.mutateQueue.bind(peer);
    const plugins = createPluginClient(connection, portableContributionMode);
    let serial = 0;
    const rpc = async (method: string, params: ControlObject = {}) =>
      object(
        result(
          parseRpcEnvelope(await connection.sendFrame(encodeRpcRequest(method, ++serial, params))),
        ),
      );
    // Native frame work can exceed the ordinary RPC fixture's four-second deadline.
    const notification = (method: string) =>
      new Promise<ControlObject>((accept, reject) => {
        const timeout = setTimeout(() => {
          detach();
          reject(new Error(`benchmark timed out waiting for ${method}`));
        }, 15000);
        const detach = connection.onFrame((frame) => {
          const envelope = parseRpcEnvelope(frame);
          if (envelope.kind !== "notification" || envelope.method !== method) return;
          clearTimeout(timeout);
          detach();
          accept(object(envelope.params));
        });
      });
    let preparedProfileId: string | undefined;
    try {
      if (phase === "prepare") {
        preparedProfileId = (await peer.openWorkspace()).runtime.profile.id;
        if (selected)
          for (const name of ["notifications", "memory", "plan"]) {
            const artifact = resolve(`plugins/${name}/sypi-${name}-0.1.0.tgz`);
            const review = await rpc("client.plugins.review", {
              artifactPath: artifact,
              sha256: `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`,
            });
            assert.equal(typeof review["reviewId"], "string");
            await rpc("client.plugins.approve", { reviewId: review["reviewId"] as string });
            const snapshot = await plugins.contributionSnapshot(name);
            assert.ok(
              snapshot.snapshot.records.some((entry) => entry.state === "eligible"),
              `${name} must be active`,
            );
            await plugins.setPluginEnabled(`local:sypi-${name}`, name, "profile", false);
          }
      } else if (phase === "library" || phase === "library-read") {
        const defaultProfile = (await peer.openWorkspace()).runtime.profile.id;
        const seedCount = phase === "library" ? 300 : 0;
        for (let index = 0; index < seedCount; index++) {
          const created = await peer.createProfile(`Benchmark ${index}`);
          assert.equal(created.status, "created");
          if (created.status !== "created") throw new Error("profile creation refused");
          await peer.loadDraft(created.profile.id);
          await rpc("client.profile.authReferences.select", {
            profileId: created.profile.id,
            credentialReference: provider.credentialReference,
            modelReference: provider.modelReference,
          });
          assert.equal((await peer.saveDraft(created.profile.id)).status, "saved");
          const opened = await peer.selectProfile(created.profile.id);
          const terminal = notification("runtime.session.terminal");
          assert.equal(
            (
              await rpc("client.session.submit", {
                sequenceId: `seed-${index}`,
                selectionRevision: opened.runtime.selectionRevision,
                payload: { text: `Benchmark needle ${index}` },
              })
            )["status"],
            "admitted",
          );
          assert.equal((await terminal)["status"], "completed");
          assert.equal(
            (
              await peer.updateSessionMetadata(opened.runtime.projection.identity.sessionId, "0", {
                title: `Benchmark ${index}`,
                pinned: false,
                archived: false,
              })
            ).status,
            "updated",
          );
        }
        await peer.selectProfile(defaultProfile);
        const library = createRecordedSessionLibrary(
          { connectionId: "benchmark", profileId: "benchmark", generation: 1, connected: true },
          peer,
          () => {},
        );
        const renderer = renderView(library.source, {
          viewport: { columns: 100, rows: 42 },
          actions: library.actions,
        });
        const idle = async () => {
          await library.source.whenIdle();
          assert.ok((await renderer.user.idle()).ok);
        };
        const { click } = createNativeJourney(renderer, idle);
        try {
          for (let repeat = 0; repeat < 3; repeat++) {
            const began = performance.now();
            let count = 0;
            let cursor: string | undefined;
            do {
              const page = await peer.pageSessionCatalog(DEFAULT_SESSION_CATALOG_QUERY, cursor);
              count += page.sessions.length;
              cursor = page.nextCursor ?? undefined;
            } while (cursor);
            assert.ok(count >= 300);
            record("catalog300RpcMs", performance.now() - began);
            const navigation = performance.now();
            await click("button", "Refresh");
            await waitForNativeWorkspace(
              library,
              renderer,
              () =>
                renderer.screen.getByRole("button", { name: "Next" }).node?.state.disabled ===
                false,
              "catalog refresh",
            );
            record("libraryRefreshFrameMs", performance.now() - navigation);
            const nextPage = performance.now();
            await click("button", "Next");
            await waitForNativeWorkspace(
              library,
              renderer,
              () =>
                renderer.screen.getByRole("button", { name: "Previous" }).node?.state.disabled ===
                false,
              "catalog next page",
            );
            record("libraryNextFrameMs", performance.now() - nextPage);
            await click("button", "Previous");
            await click("textbox", "Search session titles");
            const filter = performance.now();
            assert.ok((await renderer.user.fill("Benchmark")).ok);
            await idle();
            record("libraryTitleDraftFrameMs", performance.now() - filter);
            const titleQuery = performance.now();
            const named: SessionCatalogPage = await peer.pageSessionCatalog({
              ...DEFAULT_SESSION_CATALOG_QUERY,
              title: "Benchmark",
            });
            assert.ok(named.sessions.length > 0);
            record("libraryTitleSearch300RpcMs", performance.now() - titleQuery);
            const search = performance.now();
            const page: { readonly hits: readonly unknown[] } =
              await peer.searchRecordedMessages("needle");
            assert.ok(page.hits.length > 0);
            record("search300RpcMs", performance.now() - search);
          }
          record("libraryResources", census());
        } finally {
          renderer.dispose();
          library.dispose();
        }
      } else {
        await runPrivateNativeApplication({
          attach: { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
          presentation,
          runUi: async (workspace) => {
            record("clientWorkspaceMs", performance.now() - runtimeReady);
            const renderStart = performance.now();
            const renderer = testRender(
              { ...workspace.source, dispose() {} },
              {
                viewport: { columns: 100, rows: 42 },
                actions: workspace.actions,
              },
            );
            let rendererAttached = true;
            const idle = async () => {
              await workspace.source.whenIdle?.();
              if (rendererAttached) assert.ok((await renderer.user.idle()).ok);
            };
            try {
              await idle();
              record("initialRenderMs", performance.now() - renderStart);
              record("firstFrameLocalMs", performance.now() - start);
              const parentStart = process.env["SYPI_PERF_START_NS"];
              if (parentStart)
                record(
                  "processToFirstFrameMs",
                  Number(process.hrtime.bigint() - BigInt(parentStart)) / 1e6,
                );
              await enterNativeWorkspace(workspace, renderer);
              const opened = await peer.openWorkspace();
              behavior = "stream";
              assert.equal(
                (
                  await rpc("client.session.submit", {
                    sequenceId: `stream-${process.pid}`,
                    selectionRevision: opened.runtime.selectionRevision,
                    payload: { text: "Stream fixture" },
                  })
                )["status"],
                "admitted",
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => renderer.screen.captureText().includes("Streaming fixture"),
                "streamed text",
              );
              record("fixtureFirstByteWaitMs", firstBytes - fetchStarted);
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("textbox", { name: "Message input" }),
                  )
                ).ok,
              );
              assert.ok(controller);
              for (let index = 0; index < 5; index++) {
                controller.enqueue(
                  encoder.encode(chunk({ content: ` output-${index} ${"x".repeat(512)}` })),
                );
                const typed = performance.now();
                assert.ok((await renderer.user.text("x")).ok);
                record("typingInputMs", performance.now() - typed);
                await idle();
                assert.equal(
                  renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
                  "x".repeat(index + 1),
                );
                record("typingStreamingFrameMs", performance.now() - typed);
              }
              record("streamResources", census());
              if (detachRenderer) {
                assert.ok(renderer.dispose().ok);
                rendererAttached = false;
              }
              const active = (await peer.openWorkspace()).activeStop;
              assert.ok(active);
              const terminal = notification("runtime.session.terminal");
              const cancel = performance.now();
              await peer.stopSession(active.identity, active.submissionId, active.execution);
              record("cancelRpcMs", performance.now() - cancel);
              const ended = await terminal;
              assert.equal(ended["status"], "stopped");
              record("cancelToTerminalMs", performance.now() - cancel);
              record("cancelToProviderAbortMs", providerAborted - cancel);
              record("providerAbortToTerminalMs", performance.now() - providerAborted);
              await idle();
              if (rendererAttached) record("cancelToFrameMs", performance.now() - cancel);
              await mutateQueue("continue");
              behavior = "approval";
              const pending = notification("runtime.approval.pending");
              const next = await peer.openWorkspace();
              assert.equal(
                (
                  await rpc("client.session.submit", {
                    sequenceId: `approval-${process.pid}`,
                    selectionRevision: next.runtime.selectionRevision,
                    payload: { text: "Read fixture" },
                  })
                )["status"],
                "admitted",
              );
              await pending;
              const approval = (await peer.openWorkspace()).pendingApproval;
              assert.ok(approval);
              const completed = notification("runtime.session.terminal");
              const decision = performance.now();
              await peer.decideApproval(approval, "allow-once");
              record("approvalRpcMs", performance.now() - decision);
              assert.equal((await completed)["status"], "completed");
              assert.ok(readResultVerified, "approval sample requires a successful sentinel read");
              record("approvalToTerminalMs", performance.now() - decision);
              record("approvalToProviderFetchMs", fetchStarted - decision);
              record("approvalProviderWaitMs", providerCompleted - fetchStarted);
              record("providerCompleteToTerminalMs", performance.now() - providerCompleted);
              await idle();
              if (rendererAttached) record("approvalToFrameMs", performance.now() - decision);
            } finally {
              if (rendererAttached) renderer.dispose();
            }
          },
        });
      }
      record("finalResources", census());
    } catch (error) {
      record("failureSnapshot", await peer.openWorkspace());
      throw error;
    } finally {
      await connection.close();
      await app.close();
    }
    if (phase === "prepare" && selected) {
      // Stage each install disabled to avoid simultaneous old/new graph host reservations.
      const store = openPrivateProfileStore({
        stateDirectory: join(root, "state"),
        workspaceDirectory: join(root, "workspace"),
      });
      const profile = store.listProfiles().find((entry) => entry.id === preparedProfileId);
      assert.ok(profile);
      assert.deepEqual(
        store.save(
          {
            ...profile,
            sections: {
              ...profile.sections,
              pluginConfiguration: {
                ...profile.sections.pluginConfiguration,
                local: {
                  ...profile.sections.pluginConfiguration?.local,
                  hostPackages: ["notifications", "memory", "plan"].map((name) => ({
                    origin: `local:sypi-${name}`,
                    packageId: name,
                    enabled: true,
                  })),
                },
              },
            },
          },
          [],
        ),
        [],
      );
    }
    record(
      "localCpuMs",
      Object.values(process.cpuUsage(cpu)).reduce((sum, value) => sum + value, 0) / 1000,
    );
    record("elapsedMs", performance.now() - start);
    process.stdout.write(
      `${JSON.stringify({ type: "sypi.performance", selected, presentation, phase, detachRenderer, records })}\n`,
    );
  },
);
