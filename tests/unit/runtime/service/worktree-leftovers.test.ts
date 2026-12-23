import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { test } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { ChildWorktrees } from "../../../../packages/runtime/src/sessions/child-worktree.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  });

test("a restarted runtime sweeps a crashed child's worktrees and offers the unsettled one to Apply or Discard", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-leftover-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "work");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  git(workspaceDirectory, "init", "-q");
  git(workspaceDirectory, "config", "core.autocrlf", "false");
  writeFileSync(join(workspaceDirectory, "a.txt"), "one\n");
  git(workspaceDirectory, "add", "-A");
  git(workspaceDirectory, "commit", "-qm", "init");
  // What the crashed runtime left: one child that changed nothing, one that edited a file.
  const previous = new ChildWorktrees(workspaceDirectory, join(stateDirectory, "worktrees"));
  const idle = await previous.create("aaaaaaaa-idle");
  const edited = await previous.create("bbbbbbbb-edit");
  writeFileSync(join(edited.root, "a.txt"), "one\ntwo\n");
  const runtime = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const connection = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.user,
  });
  const call = async (method: string, params: Record<string, string> = {}) =>
    parseRpcEnvelope(await connection.sendFrame(encodeRpcRequest(method, method, params)));
  try {
    const listed = await call("client.worktrees.leftovers");
    assert.equal(listed.kind, "response");
    assert.deepEqual(
      "result" in listed &&
        (listed.result as { leftovers: { id: string; files: string[] }[] }).leftovers.map(
          ({ id, files }) => ({ id, files }),
        ),
      [{ id: "bbbbbbbb-edit", files: ["a.txt"] }],
    );
    assert.equal(existsSync(idle.path), false);
    assert.equal(git(workspaceDirectory, "branch", "--list", idle.branch).trim(), "");
    const refused = await call("client.worktrees.settle", { id: "nope", action: "apply" });
    assert.ok("error" in refused);
    const applied = await call("client.worktrees.settle", {
      id: "bbbbbbbb-edit",
      action: "apply",
    });
    assert.ok("result" in applied);
    assert.equal(readFileSync(join(workspaceDirectory, "a.txt"), "utf8"), "one\ntwo\n");
    assert.equal(existsSync(edited.path), false);
    const after = await call("client.worktrees.leftovers");
    assert.deepEqual("result" in after && (after.result as { leftovers: unknown[] }).leftovers, []);
  } finally {
    await connection.close();
    await runtime.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 20_000);

const childWork = {
  worktreeBase: "",
  branchPrefix: "sypi/child-",
  keepWorktrees: false,
  isolation: true,
  autoApply: false,
  maxRuntimeSeconds: 0,
};

/** A runtime whose workspace repository has an abandoned, edited child worktree under `copies`. */
async function withAbandonedCopy() {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-leftover-base-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "work");
  const copies = join(directory, "copies");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  git(workspaceDirectory, "init", "-q");
  git(workspaceDirectory, "config", "core.autocrlf", "false");
  writeFileSync(join(workspaceDirectory, "a.txt"), "one\n");
  git(workspaceDirectory, "add", "-A");
  git(workspaceDirectory, "commit", "-qm", "init");
  const edited = await new ChildWorktrees(workspaceDirectory, copies).create("cccccccc-edit");
  writeFileSync(join(edited.root, "a.txt"), "one\ntwo\n");
  const runtime = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const connection = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.user,
  });
  const call = async (method: string, params: ControlObject) =>
    parseRpcEnvelope(await connection.sendFrame(encodeRpcRequest(method, method, params)));
  const push = (worktreeBase: string) =>
    call("client.runtime.policy.set", {
      resumeJitterSeconds: 15,
      redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
      childWork: { ...childWork, worktreeBase },
    });
  const leftovers = async () => {
    const listed = await call("client.worktrees.leftovers", {});
    return "result" in listed
      ? (listed.result as { leftovers: { id: string }[] }).leftovers.map(({ id }) => id)
      : listed;
  };
  const close = async () => {
    await connection.close();
    await runtime.close();
    rmSync(directory, { recursive: true, force: true });
  };
  return { copies, edited, push, leftovers, close };
}

test("the first policy naming a copies folder sweeps it at start", async () => {
  const run = await withAbandonedCopy();
  try {
    assert.ok("result" in (await run.push(run.copies)));
    assert.deepEqual(await run.leftovers(), ["cccccccc-edit"]);
  } finally {
    await run.close();
  }
}, 20_000);

test("a later policy naming another copies folder does not sweep it mid-session", async () => {
  const run = await withAbandonedCopy();
  try {
    assert.ok("result" in (await run.push("")));
    assert.ok("result" in (await run.push(run.copies)));
    assert.deepEqual(await run.leftovers(), []);
    assert.equal(existsSync(run.edited.path), true);
  } finally {
    await run.close();
  }
}, 20_000);

test("a crashed child's worktree of another folder is offered once a window opens in that folder", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-leftover-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "work");
  const other = join(directory, "other");
  mkdirSync(stateDirectory, { mode: 0o700 });
  for (const folder of [workspaceDirectory, other]) {
    mkdirSync(folder, { mode: 0o700 });
    git(folder, "init", "-q");
    git(folder, "config", "core.autocrlf", "false");
    writeFileSync(join(folder, "a.txt"), "one\n");
    git(folder, "add", "-A");
    git(folder, "commit", "-qm", "init");
  }
  const edited = await new ChildWorktrees(other, join(stateDirectory, "worktrees")).create(
    "cccccccc-other",
  );
  writeFileSync(join(edited.root, "a.txt"), "one\nthree\n");
  const runtime = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const connection = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.user,
  });
  const call = async (method: string, params: Record<string, string> = {}) =>
    parseRpcEnvelope(await connection.sendFrame(encodeRpcRequest(method, method, params)));
  const leftovers = async () => {
    const listed = await call("client.worktrees.leftovers");
    return "result" in listed
      ? (listed.result as { leftovers: { id: string; files: string[] }[] }).leftovers.map(
          ({ id, files }) => ({ id, files }),
        )
      : listed;
  };
  try {
    assert.deepEqual(await leftovers(), []);
    assert.ok("result" in (await call("client.runtime.open", { workspace: other })));
    assert.deepEqual(await leftovers(), [{ id: "cccccccc-other", files: ["a.txt"] }]);
    assert.ok(
      "result" in
        (await call("client.worktrees.settle", { id: "cccccccc-other", action: "apply" })),
    );
    assert.equal(readFileSync(join(other, "a.txt"), "utf8"), "one\nthree\n");
    assert.equal(readFileSync(join(workspaceDirectory, "a.txt"), "utf8"), "one\n");
  } finally {
    await connection.close();
    await runtime.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 20_000);
