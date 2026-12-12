import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { privateRuntimeCommandApproval } from "../../../packages/client/src/remote-profile-peer/approval-wire.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";

const mainPath = fileURLToPath(new URL("../../../packages/runtime/src/main.ts", import.meta.url));
let rpcId = 0;

async function rpc(client: PrivateLocalConnection, method: string, params: object) {
  const envelope = parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `shutdown-${++rpcId}`, params as never)),
  );
  if (envelope.kind !== "response" || "error" in envelope)
    throw new Error(`request failed: ${JSON.stringify(envelope)}`);
  return envelope.result as Record<string, unknown>;
}

interface Started {
  readonly child: ChildProcessWithoutNullStreams;
  readonly closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  readonly client: PrivateLocalConnection;
  readonly socketPath: string;
}

async function start(
  state: string,
  workspace: string,
  extra: readonly string[] = ["--fixture-provider"],
): Promise<Started> {
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      mainPath,
      "--state-directory",
      state,
      "--workspace",
      workspace,
      "--allow-files",
      "allowed",
      ...extra,
    ],
    { stdio: "pipe" },
  );
  child.stdin.end();
  child.stderr.resume();
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("close", (code, signal) => resolve({ code, signal })),
  );
  const paths = await new Promise<{ socketPath: string; credentialPath: string }>(
    (resolve, reject) => {
      let socketPath = "";
      void closed.then(() => reject(new Error("runtime exited before it was ready")));
      createInterface({ input: child.stdout }).on("line", (line) => {
        if (line.startsWith("Socket: ")) socketPath = line.slice("Socket: ".length);
        if (line.startsWith("User credential: ") && socketPath)
          resolve({ socketPath, credentialPath: line.slice("User credential: ".length) });
      });
    },
  );
  return { child, closed, client: await connectPrivateLocalService(paths), ...paths };
}

it("SIGTERM with an unanswered approval stops the runtime and frees its socket", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-shutdown-"));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(join(workspace, "allowed", "notes.txt"), "before\n");
  let first: Started | undefined;
  let second: Started | undefined;
  try {
    first = await start(state, workspace);
    const pending = new Promise<void>((resolve) =>
      first?.client.onFrame((frame) => {
        const envelope = parseRpcEnvelope(frame);
        if (envelope.kind === "notification" && envelope.method === "runtime.approval.pending")
          resolve();
      }),
    );
    const opened = await rpc(first.client, "client.runtime.open", {});
    await rpc(first.client, "client.session.submit", {
      sequenceId: "shutdown-1",
      payload: { text: "Read and update the selected file." },
      selectionRevision: opened["selectionRevision"],
    });
    await pending;

    const begun = Date.now();
    first.child.kill("SIGTERM");
    const exit = await Promise.race([
      first.closed,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 12_000)),
    ]);
    expect(exit).toEqual({ code: 0, signal: null });
    expect(Date.now() - begun).toBeLessThan(12_000);
    expect(existsSync(first.socketPath)).toBe(false);

    // The next client gets the workspace; the unanswered approval is not replayed.
    second = await start(state, workspace);
    const reopened = await rpc(second.client, "client.runtime.open", {});
    expect(reopened["pendingApproval"]).toBeUndefined();
  } finally {
    for (const started of [first, second]) {
      started?.child.kill("SIGKILL");
      await started?.closed;
    }
    rmSync(root, { recursive: true, force: true });
  }
}, 40_000);

const EXITED = { exit: { code: 0, signal: null }, socketLeft: false };
const IDLE = ["--idle-timeout-ms", "300"];
// A pending approval keeps the runtime this long before the idle timeout applies.
const APPROVAL_WINDOW = ["--approval-unattended-ms", "500"];

/** Resolves with the exit, or null when the runtime is still alive after `ms`. */
async function exitWithin(started: Started, ms: number) {
  return await Promise.race([
    started.closed,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

async function idleRuntime(
  extra: readonly string[],
  scenario: (started: Started, opened: Record<string, unknown>) => Promise<void>,
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-idle-exit-"));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(join(workspace, "allowed", "notes.txt"), "before\n");
  const started = await start(state, workspace, [...IDLE, ...APPROVAL_WINDOW, ...extra]);
  try {
    await scenario(started, await rpc(started.client, "client.runtime.open", {}));
    await started.client.close();
    const exit = await exitWithin(started, 10_000);
    return { exit, socketLeft: existsSync(started.socketPath) };
  } finally {
    started.child.kill("SIGKILL");
    await started.closed;
    rmSync(root, { recursive: true, force: true });
  }
}

const waitFor = (started: Started, method: string) =>
  new Promise<void>((resolve) =>
    started.client.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind === "notification" && envelope.method === method) resolve();
    }),
  );

const submit = (started: Started, opened: Record<string, unknown>) =>
  rpc(started.client, "client.session.submit", {
    sequenceId: "idle-1",
    payload: { text: "Read and update the selected file." },
    selectionRevision: opened["selectionRevision"],
  });

it("a runtime nobody is attached to and nothing is running in exits on its idle timeout", async () => {
  expect(await idleRuntime(["--fixture-provider"], async () => undefined)).toEqual(EXITED);
}, 30_000);

it("a runtime started with --background outlives its idle timeout and leaves only when signalled", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-background-"));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace);
  const started = await start(state, workspace, [...IDLE, "--fixture-provider", "--background"]);
  try {
    await rpc(started.client, "client.runtime.open", {});
    await started.client.close();
    // Several idle timeouts pass with no client attached.
    expect(await exitWithin(started, 1500)).toBeNull();
    started.child.kill("SIGTERM");
    expect(await exitWithin(started, 12_000)).toEqual({ code: 0, signal: null });
    expect(existsSync(started.socketPath)).toBe(false);
  } finally {
    started.child.kill("SIGKILL");
    await started.closed;
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

it("a runtime whose state folder was removed still exits on SIGTERM", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-state-gone-"));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace);
  const started = await start(state, workspace, ["--fixture-provider", "--background"]);
  try {
    await rpc(started.client, "client.runtime.open", {});
    await started.client.close();
    rmSync(state, { recursive: true, force: true });
    started.child.kill("SIGTERM");
    expect(await exitWithin(started, 12_000)).toEqual({ code: 0, signal: null });
  } finally {
    started.child.kill("SIGKILL");
    await started.closed;
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

it("a runtime whose last client leaves a run waiting for approval exits on its idle timeout", async () => {
  expect(
    await idleRuntime(["--fixture-provider"], async (started, opened) => {
      const pending = waitFor(started, "runtime.approval.pending");
      await submit(started, opened);
      await pending;
    }),
  ).toEqual(EXITED);
}, 30_000);

it("a runtime whose last client leaves right after submitting, before any approval, still exits on its idle timeout", async () => {
  expect(
    await idleRuntime(["--fixture-provider"], async (started, opened) => {
      await submit(started, opened);
    }),
  ).toEqual(EXITED);
}, 30_000);

it("a runtime exits on its idle timeout with a background command still running", async () => {
  const node = realpathSync(process.execPath);
  expect(
    await idleRuntime(
      [
        "--fixture-provider",
        "--fixture-provider-scenario",
        "jobs",
        "--allow-command",
        node,
        "--command-approval",
        "always-ask",
      ],
      async (started, opened) => {
        const terminal = waitFor(started, "runtime.session.terminal");
        const peer = createRemoteProfilePeer(started.client);
        await peer.openWorkspace();
        started.client.onFrame((frame) => {
          const envelope = parseRpcEnvelope(frame);
          if (envelope.kind !== "notification") return;
          if (envelope.method !== "runtime.command.approval.pending") return;
          const approval = privateRuntimeCommandApproval(envelope.params);
          if (!approval) return;
          void peer.decideCommandApproval(
            {
              approvalId: approval.approvalId,
              callId: approval.callId,
              execution: approval.execution,
              binding: approval.bindings.decision,
            },
            "allow-once",
          );
        });
        await submit(started, opened);
        // The reply ends with its watcher still running in the background.
        await terminal;
      },
    ),
  ).toEqual(EXITED);
}, 60_000);
