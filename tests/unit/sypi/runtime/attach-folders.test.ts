import { fork } from "node:child_process";
import {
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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as ChildProcessModule from "node:child_process";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application/types.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcParams,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { writePrivateJsonAtomic } from "../../../../packages/runtime/src/storage/private-files.ts";
import {
  attachOrStartRuntime,
  type RuntimeEndpoint,
} from "../../../../apps/sypi/src/runtime/attach.ts";
import { eventually } from "../../../helpers/eventually.ts";

// One runtime serves every folder its windows open. Real forks; afterEach ends them.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>();
  return { ...actual, fork: vi.fn<typeof actual.fork>(actual.fork) };
});

const RUNTIME = new URL("../../../../packages/runtime/src/main.ts", import.meta.url);
let root: string;
let state: string;
let first: string;
let second: string;
let connections: PrivateLocalConnection[] = [];
let asked: string[] = [];

beforeEach(() => {
  vi.mocked(fork).mockClear();
  asked = [];
  root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-attach-folders-")));
  state = join(root, "state");
  first = join(root, "first");
  second = join(root, "second");
  mkdirSync(state, { mode: 0o700 });
  for (const folder of [first, second]) {
    mkdirSync(join(folder, "allowed"), { recursive: true });
    writeFileSync(join(folder, "allowed", "notes.txt"), "before\n");
  }
});

afterEach(async () => {
  for (const connection of connections) await connection.close().catch(() => undefined);
  connections = [];
  for (const result of vi.mocked(fork).mock.results)
    if (result.type === "return") result.value.kill("SIGTERM");
  await eventually(() => {
    if (existsSync(join(state, "runtime-user.token"))) throw new Error("runtime still running");
  });
  rmSync(root, { recursive: true, force: true });
});

const serving = (workspace: string) => [
  "--state-directory",
  state,
  "--workspace",
  workspace,
  "--idle-timeout-ms",
  "60000",
  "--fixture-provider",
  "--allow-files",
  "allowed",
  "--allow-file-writes",
  "allowed",
];

/** A window bound to `workspace` that allows each file read or edit it is asked about once. */
async function window(endpoint: RuntimeEndpoint, workspace: string) {
  const connection = await connectPrivateLocalService({
    socketPath: endpoint.socketPath,
    credentialPath: endpoint.userCredentialPath,
  });
  connections.push(connection);
  const peer = createRemoteProfilePeer(connection);
  const ended = new Map<unknown, (status: unknown) => void>();
  connection.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification") return;
    if (envelope.method === "runtime.approval.pending") {
      const approval = envelope.params as unknown as PrivateRuntimeApproval;
      // Every window showing the chat hears its approval; the one that runs it answers.
      if (ended.size > 0) {
        asked.push(approval.resourcePath);
        void peer.decideApproval(approval, "allow-once").catch(() => undefined);
      }
    }
    if (envelope.method === "runtime.session.terminal") {
      const terminal = envelope.params as { submissionId: string; status: string };
      ended.get(terminal.submissionId)?.(terminal.status);
    }
  });
  let serial = 0;
  const rpc = async (method: string, params: RpcParams = {}) => {
    const reply = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, `w-${++serial}`, params)),
    );
    if (reply.kind !== "response" || "error" in reply)
      throw new Error(`${method} failed: ${JSON.stringify(reply)}`);
    return reply.result as ControlObject;
  };
  let opened = await rpc("client.runtime.open", { workspace });
  const profileId = (opened["profile"] as ControlObject)["id"] as string;
  return {
    /** A chat of this window's own, so a turn in another folder does not claim its chat. */
    newChat: async () => {
      await rpc("client.session.create", { profileId });
      opened = await rpc("client.runtime.open");
    },
    run: async (text: string) => {
      const sequenceId = `${workspace}-${++serial}`;
      const terminal = new Promise<unknown>((resolve) => ended.set(sequenceId, resolve));
      const answer = await rpc("client.session.submit", {
        sequenceId,
        payload: { text },
        selectionRevision: opened["selectionRevision"],
      });
      if (answer["status"] !== "admitted") throw new Error(JSON.stringify(answer));
      return await terminal;
    },
    /** Takes the selection other windows' changes moved on. */
    reopen: async () => {
      opened = await rpc("client.runtime.open");
    },
  };
}

it("a runtime serving one folder is attached for another without a replacement, and runs each window's turn in its own folder", async () => {
  const endpoint = await attachOrStartRuntime(state, first, serving(first), RUNTIME);
  const inFirst = await window(endpoint, first);
  // The first window stays attached, so a runtime that served one folder could not be replaced.
  const attached = await attachOrStartRuntime(state, second, serving(second), RUNTIME);
  expect(attached).toEqual(endpoint);
  const inSecond = await window(attached, second);
  await inSecond.newChat();
  await expect(inSecond.run("Read and update the selected file.")).resolves.toBe("completed");
  const edited = join(second, "allowed", "notes.txt");
  expect(asked).toEqual([edited, edited]);
  expect(readFileSync(edited, "utf8")).toBe("after approved edit\n");
  expect(readFileSync(join(first, "allowed", "notes.txt"), "utf8")).toBe("before\n");
  // The first window still works in its own folder on the same runtime.
  await inFirst.reopen();
  await expect(inFirst.run("A new explicit request.")).resolves.toBe("completed");
  expect(vi.mocked(fork)).toHaveBeenCalledOnce();
}, 30_000);

it("a folder a stopped runtime from before shared runtimes recorded does not hold a launch for another folder", async () => {
  // What such a runtime leaves behind: the one folder it worked in, with nothing listening.
  writePrivateJsonAtomic(
    join(state, "runtime-workspace.json"),
    { workspaceDirectory: first },
    8192,
  );
  const endpoint = await attachOrStartRuntime(state, second, serving(second), RUNTIME);
  const inSecond = await window(endpoint, second);
  await expect(inSecond.run("Read and update the selected file.")).resolves.toBe("completed");
  const edited = join(second, "allowed", "notes.txt");
  expect(asked).toEqual([edited, edited]);
  expect(readFileSync(edited, "utf8")).toBe("after approved edit\n");
  expect(readFileSync(join(first, "allowed", "notes.txt"), "utf8")).toBe("before\n");
}, 30_000);
