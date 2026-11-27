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
} from "../../client/src/local-connection.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";

const mainPath = fileURLToPath(new URL("./main.ts", import.meta.url));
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

async function start(state: string, workspace: string): Promise<Started> {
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
      "--fixture-provider",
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
