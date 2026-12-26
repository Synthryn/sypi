import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  openJournal,
  type JournalScope,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  createRootedFileTools,
  resolveAddedRoots,
} from "../../../../packages/runtime/src/tools/added-roots.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileOwnerPort,
  ManagedFileWriteApprovalRequest,
} from "../../../../packages/runtime/src/tools/managed-files/types.ts";

const scope: JournalScope = {
  identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
  clientId: "client-1",
  submissionId: "submission-1",
};
const execution = {
  profileId: "profile-1",
  runId: "run-1",
  generation: "generation-1",
  configRevision: "revision-1",
};

let base: string;
let workspace: string;
let added: string;
let outside: string;
let journal: OpenJournal;
const edits: ManagedFileApprovalRequest[] = [];
const writes: ManagedFileWriteApprovalRequest[] = [];

const owner: ManagedFileOwnerPort = {
  requestEdit: (request) => {
    edits.push(request);
    return Promise.resolve({ approvalId: `approval-${request.callId}` });
  },
  requestWrite: (request) => {
    writes.push(request);
    return Promise.resolve({
      approvalId: `approval-${request.callId}`,
      approvalBinding: request.approvalBinding,
    });
  },
  isRevoked: () => false,
  isRevokedNow: () => false,
};

const tools = (directories: readonly string[]) =>
  createRootedFileTools({
    root: workspace,
    directories,
    execution,
    scope,
    policy: {
      grants: [
        { id: "read", directory: ".", operations: ["read"] },
        { id: "edit", directory: ".", operations: ["edit"] },
        { id: "write", directory: ".", operations: ["write"] },
      ],
    },
    owner,
    journal,
  });

beforeEach(async () => {
  base = mkdtempSync(join(realpathSync(tmpdir()), "sypi-added-roots-"));
  workspace = join(base, "workspace");
  added = join(base, "added");
  outside = join(base, "outside");
  for (const directory of [workspace, added, outside]) mkdirSync(directory);
  writeFileSync(join(workspace, "own.txt"), "workspace text\n");
  writeFileSync(join(added, "a.txt"), "added text\n");
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  symlinkSync(outside, join(added, "dir-link"));
  symlinkSync(join(outside, "secret.txt"), join(added, "file-link.txt"));
  journal = await openJournal(join(base, "journal.sqlite"));
  await journal.admit({ scope, payload: { message: "added roots" } });
  edits.length = 0;
  writes.length = 0;
});

afterEach(async () => {
  await journal.close();
  rmSync(base, { recursive: true, force: true });
});

it("reads, edits and writes in an added root and names that root in the approval", async () => {
  const rooted = await tools([added]);
  const read = await rooted.read({ callId: "read-added", path: join(added, "a.txt") });
  expect(read).toMatchObject({ status: "completed", text: "added text\n" });
  if (read.status !== "completed" || read.operation !== "read") throw new Error("read failed");

  const edit = await rooted.edit({
    callId: "edit-added",
    path: join(added, "a.txt"),
    expectedRevision: read.revision,
    replacement: "changed\n",
  });
  expect(edit).toMatchObject({ status: "completed", operation: "edit" });
  expect(readFileSync(join(added, "a.txt"), "utf8")).toBe("changed\n");
  expect(edits[0]).toMatchObject({
    workspaceRoot: added,
    addedRoot: true,
    path: "a.txt",
    resourcePath: join(added, "a.txt"),
  });

  const created = await rooted.write?.({
    callId: "write-added",
    path: join(added, "new.txt"),
    mode: "create",
    expectedRevision: null,
    content: "fresh\n",
  });
  expect(created).toMatchObject({ status: "completed", operation: "write" });
  expect(readFileSync(join(added, "new.txt"), "utf8")).toBe("fresh\n");
  expect(writes[0]).toMatchObject({ workspaceRoot: added, addedRoot: true });
});

it("keeps relative paths on the workspace root and marks nothing as an added root", async () => {
  const rooted = await tools([added]);
  const read = await rooted.read({ callId: "read-own", path: "own.txt" });
  expect(read).toMatchObject({ status: "completed", text: "workspace text\n" });
  if (read.status !== "completed" || read.operation !== "read") throw new Error("read failed");
  await rooted.edit({
    callId: "edit-own",
    path: "own.txt",
    expectedRevision: read.revision,
    replacement: "x\n",
  });
  expect(edits[0]?.addedRoot).toBeUndefined();
  expect(edits[0]?.workspaceRoot).toBe(workspace);
});

it("takes an absolute path inside the workspace as that file, also through a link to the root", async () => {
  symlinkSync(workspace, join(base, "workspace-link"));
  symlinkSync(join(outside, "secret.txt"), join(workspace, "escape.txt"));
  const rooted = await tools([]);
  for (const [callId, path] of [
    ["abs", join(workspace, "own.txt")],
    ["linked", join(base, "workspace-link", "own.txt")],
  ] as const)
    await expect(rooted.read({ callId, path })).resolves.toMatchObject({
      status: "completed",
      text: "workspace text\n",
    });
  // A link out of the workspace is refused by either name.
  for (const [callId, path] of [
    ["escape-abs", join(workspace, "escape.txt")],
    ["escape-rel", "escape.txt"],
  ] as const)
    await expect(rooted.read({ callId, path })).rejects.toThrow(/symlinks/);
});

it("denies absolute paths outside every root, including parent segments, and relative ones stay in the workspace", async () => {
  const rooted = await tools([added]);
  const denied = {
    status: "denied",
    reason: "policy",
    detail: expect.stringContaining("outside the workspace") as string,
  };
  await expect(
    rooted.read({ callId: "read-outside", path: join(outside, "secret.txt") }),
  ).resolves.toEqual(denied);
  await expect(
    rooted.read({ callId: "read-dotdot", path: `${added}/../outside/secret.txt` }),
  ).resolves.toEqual(denied);
  await expect(
    rooted.edit({
      callId: "edit-outside",
      path: join(outside, "secret.txt"),
      expectedRevision: "sha256:0",
      replacement: "x",
    }),
  ).resolves.toEqual(denied);
  await expect(
    rooted.write?.({
      callId: "write-outside",
      path: join(outside, "new.txt"),
      mode: "create",
      expectedRevision: null,
      content: "x",
    }),
  ).resolves.toEqual(denied);
  expect(existsSync(join(outside, "new.txt"))).toBe(false);
  await expect(rooted.read({ callId: "read-rel", path: "../added/a.txt" })).rejects.toThrow(
    /parent segments/,
  );
  const plain = await tools([]);
  await expect(plain.read({ callId: "read-abs", path: join(added, "a.txt") })).resolves.toEqual(
    denied,
  );
});

it("refuses symlinks inside an added root that point outside it", async () => {
  const rooted = await tools([added]);
  await expect(
    rooted.read({ callId: "read-link-dir", path: join(added, "dir-link", "secret.txt") }),
  ).rejects.toThrow(/symlinks/);
  await expect(
    rooted.read({ callId: "read-link-file", path: join(added, "file-link.txt") }),
  ).rejects.toThrow(/symlinks/);
  const written = rooted.write?.({
    callId: "write-link",
    path: join(added, "dir-link", "evil.txt"),
    mode: "create",
    expectedRevision: null,
    content: "no\n",
  });
  await expect(written).rejects.toThrow(/symlinks/);
});

it("resolves only roots that exist, are directories, lie outside the workspace and state, and are still the stored path", async () => {
  writeFileSync(join(base, "file"), "x");
  const state = join(base, "state");
  mkdirSync(join(state, "inner"), { recursive: true });
  const swapped = join(base, "swapped");
  symlinkSync(state, swapped);
  const listed = [
    added,
    join(base, "gone"),
    join(base, "file"),
    workspace,
    join(workspace, "inner"),
    swapped,
    join(added, "dir-link"),
    state,
    join(state, "inner"),
    outside,
  ];
  const roots = await resolveAddedRoots(listed, workspace, state);
  expect(roots).toEqual([added, outside]);
  await expect(resolveAddedRoots([], workspace, state)).resolves.toEqual([]);
});
