import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import { workspaceFile } from "../../../../packages/runtime/src/plugins/backends/network-files.ts";
import { createWriteBackend } from "../../../../packages/runtime/src/plugins/backends/workspace-files.ts";
import type { EffectBackendContext } from "../../../../packages/runtime/src/plugins/effects.ts";
import { commandSafety } from "../../../../packages/runtime/src/sessions/command-policy.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  clearRunEditFormat,
  setRunEditFormat,
} from "../../../../packages/runtime/src/tools/edit-formats/index.ts";
import {
  DENIED_PATH_REASON,
  isDeniedPath,
  setDeniedPaths,
} from "../../../../packages/runtime/src/tools/denied-paths.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const revisionOf = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const DENIED = { status: "rejected", reason: DENIED_PATH_REASON, forbidden: true };

const patch = (second: string) =>
  [
    "*** Begin Patch",
    "*** Add File: open/new.txt",
    "+hello",
    `*** Add File: ${second}`,
    "+hello",
    "*** End Patch",
  ].join("\n");
const action = (cwd: string) => ({ executable: "/bin/ls", argv: ["ls"], cwd });

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  setDeniedPaths([], process.cwd());
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(
  denied: readonly string[] | ((dirs: { root: string; outside: string }) => readonly string[]),
) {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-denied-"));
  const root = join(temporary, "workspace");
  const outside = join(temporary, "outside");
  for (const [dir, files] of [
    [root, { "open/a.txt": "alpha\n", "secret/b.txt": "bravo\n", "keys/c.pem": "charlie\n" }],
    [outside, { "x.txt": "xray\n" }],
  ] as const)
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), content);
    }
  writeFileSync(join(root, "secret/pic.png"), PNG);
  writeFileSync(join(root, "open/pic.png"), PNG);
  symlinkSync(outside, join(root, "link"));
  setDeniedPaths(typeof denied === "function" ? denied({ root, outside }) : denied, root);
  const scope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "client",
    submissionId: "submission",
  };
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  await journal.admit({ scope, payload: { message: "go" } });
  const execution = { profileId: "p", runId: "denied-run", generation: "g", configRevision: "c" };
  const tools = await createManagedFileTools({
    root,
    scope,
    journal,
    execution,
    policy: {
      grants: [{ id: "g", directory: ".", operations: ["read", "edit", "write"] }],
    },
    originalStore: createOriginalStore({ directory: join(temporary, "originals"), scope, journal }),
    owner: {
      requestEdit: async () => undefined,
      requestWrite: async () => undefined,
      isRevokedNow: () => false,
      isRevoked: () => false,
    },
  });
  cleanups.push(async () => {
    clearRunEditFormat(execution.runId);
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  });
  let n = 0;
  return { root, outside, tools, id: () => `call-${(n += 1)}` };
}

const caseInsensitive = process.platform === "darwin" || process.platform === "win32";

describe("matcher", () => {
  it("matches a bare name at any depth, not a longer name", async () => {
    const { root } = await fixture([".env", "secret"]);
    expect(isDeniedPath(join(root, ".env"))).toBe(true);
    expect(isDeniedPath(join(root, "pkg/.env"))).toBe(true);
    expect(isDeniedPath(join(root, "pkg/deep/secret/x.txt"))).toBe(true);
    expect(isDeniedPath(join(root, "pkg/env.txt"))).toBe(false);
    expect(isDeniedPath(join(root, "pkg/.env.example"))).toBe(false);
  });

  it.runIf(caseInsensitive)("refuses a differently-cased spelling, not a sibling", async () => {
    const { root, tools, id } = await fixture(["secret", "**/*.pem", "open/*.TMP"]);
    expect(isDeniedPath(join(root, "SECRET/b.txt"))).toBe(true);
    expect(isDeniedPath(join(root, "SECRET/new.txt"))).toBe(true);
    expect(isDeniedPath(join(root, "keys/C.PEM"))).toBe(true);
    expect(isDeniedPath(join(root, "OPEN/a.tmp"))).toBe(true);
    expect(isDeniedPath(join(root, "OPEN/a.txt"))).toBe(false);
    expect(await tools.read({ callId: id(), path: "SECRET/b.txt" })).toMatchObject(DENIED);
    expect(await tools.read({ callId: id(), path: "KEYS/C.PEM" })).toMatchObject(DENIED);
    expect(
      await tools.write?.({
        callId: id(),
        path: "Secret/new.txt",
        mode: "create",
        expectedRevision: null,
        content: "x\n",
      }),
    ).toMatchObject(DENIED);
    expect(
      await tools.search({
        callId: id(),
        path: "SECRET/b.txt",
        query: "bravo",
        range: { offset: 0, length: 100 },
        maxResults: 5,
      }),
    ).toMatchObject(DENIED);
    expect(await tools.read({ callId: id(), path: "OPEN/a.txt" })).toMatchObject({
      status: "completed",
    });
    expect(commandSafety(action(join(root, "SECRET/deep"))).refusal).toContain(DENIED_PATH_REASON);
    expect(commandSafety(action(join(root, "OPEN"))).refusal).toBeUndefined();
  });

  it("covers a folder and what is below it, not a sibling that shares the prefix", async () => {
    const { root } = await fixture(["secret"]);
    expect(isDeniedPath(join(root, "secret"))).toBe(true);
    expect(isDeniedPath(join(root, "secret/deep/new.txt"))).toBe(true);
    expect(isDeniedPath(join(root, "secrets/b.txt"))).toBe(false);
    expect(isDeniedPath(join(root, "open/a.txt"))).toBe(false);
  });

  it("takes absolute folders and globs, relative globs against the workspace", async () => {
    const { root, outside } = await fixture(({ outside: dir }) => [dir, "**/*.pem", "open/*.tmp"]);
    expect(isDeniedPath(join(outside, "x.txt"))).toBe(true);
    expect(isDeniedPath(join(root, "keys/c.pem"))).toBe(true);
    expect(isDeniedPath(join(root, "open/a.tmp"))).toBe(true);
    expect(isDeniedPath(join(root, "open/deep/a.tmp"))).toBe(false);
    expect(isDeniedPath(join(root, "open/a.txt"))).toBe(false);
  });

  it("resolves links on both sides", async () => {
    const { root } = await fixture(({ outside: dir }) => [dir]);
    expect(isDeniedPath(join(root, "link/x.txt"))).toBe(true);
    expect(isDeniedPath(join(root, "link/not-yet.txt"))).toBe(true);
    symlinkSync(join(root, "secret"), join(root, "alias"));
    setDeniedPaths(["alias"], root);
    expect(isDeniedPath(join(root, "secret/b.txt"))).toBe(true);
    expect(isDeniedPath(join(root, "open/a.txt"))).toBe(false);
  });
});

const textOf = (result: object) => ("text" in result ? String(result.text) : "");
const pathsOf = (result: object) => ("paths" in result ? (result.paths as string[]) : []);
const matchPathsOf = (result: object) =>
  "matches" in result ? (result.matches as { path: string }[]).map((match) => match.path) : [];

describe("file tools", () => {
  it("refuses a read, search, directory listing and image of a denied path, not its sibling", async () => {
    const { tools, id } = await fixture(["secret"]);
    expect(await tools.read({ callId: id(), path: "secret/b.txt" })).toMatchObject(DENIED);
    expect(await tools.read({ callId: id(), path: "secret" })).toMatchObject(DENIED);
    expect(await tools.read({ callId: id(), path: "secret/pic.png" })).toMatchObject(DENIED);
    expect(
      await tools.search({
        callId: id(),
        path: "secret/b.txt",
        query: "bravo",
        range: { offset: 0, length: 100 },
        maxResults: 5,
      }),
    ).toMatchObject(DENIED);
    expect(await tools.read({ callId: id(), path: "open/a.txt" })).toMatchObject({
      status: "completed",
      text: "alpha\n",
    });
    expect(await tools.read({ callId: id(), path: "open/pic.png" })).toMatchObject({
      operation: "read-image",
    });
    expect(await tools.read({ callId: id(), path: "open" })).toMatchObject({
      operation: "read-directory",
    });
  });

  it("leaves denied entries out of the directory tree, glob and workspace search", async () => {
    const { tools, id } = await fixture(["secret"]);
    const tree = await tools.read({ callId: id(), path: "." });
    expect(tree).toMatchObject({ operation: "read-directory" });
    expect(textOf(tree)).toContain("open/");
    expect(textOf(tree)).not.toContain("secret");
    const glob = await tools.glob({
      callId: id(),
      pattern: "**/*",
      hidden: false,
      gitignore: false,
      limit: 50,
    });
    expect(pathsOf(glob)).toContain("open/a.txt");
    expect(pathsOf(glob).join()).not.toContain("secret");
    const found = await tools.workspaceSearch({
      callId: id(),
      query: "a",
      excludes: [],
      maxFiles: 50,
      maxBytes: 65_536,
      maxResults: 50,
    });
    const paths = matchPathsOf(found);
    expect(paths).toContain("open/a.txt");
    expect(paths.join()).not.toContain("secret");
  });

  it("refuses an edit and a write of a denied file; an allowed one reaches approval", async () => {
    const { tools, id } = await fixture(["secret"]);
    const edit = (path: string, text: string) =>
      tools.edit({
        callId: id(),
        path,
        expectedRevision: revisionOf(text),
        replacement: "changed\n",
      });
    expect(await edit("secret/b.txt", "bravo\n")).toMatchObject(DENIED);
    expect(await edit("open/a.txt", "alpha\n")).toMatchObject({
      status: "denied",
      reason: "approval",
    });
    const write = (path: string) =>
      tools.write?.({
        callId: id(),
        path,
        mode: "create",
        expectedRevision: null,
        content: "new\n",
      });
    expect(await write("secret/new.txt")).toMatchObject(DENIED);
    expect(await write("open/new.txt")).toMatchObject({ status: "denied", reason: "approval" });
  });

  it("refuses a patch set that names a denied file before applying any other file", async () => {
    const { tools, id } = await fixture(["secret"]);
    setRunEditFormat("denied-run", "patchset");
    const call = (second: string) =>
      tools.edit({
        callId: id(),
        path: "open/a.txt",
        expectedRevision: revisionOf("alpha\n"),
        replacement: patch(second),
      });
    expect(await call("secret/new.txt")).toMatchObject({
      status: "rejected",
      reason: `secret/new.txt: ${DENIED_PATH_REASON}`,
      forbidden: true,
    });
    expect(await call("open/other.txt")).toMatchObject({ status: "denied", reason: "approval" });
  });

  it("refuses a path reached through a link into a denied folder", async () => {
    const { tools, id } = await fixture(({ outside: dir }) => [dir]);
    expect(await tools.read({ callId: id(), path: "link/x.txt" })).toMatchObject(DENIED);
    expect(await tools.read({ callId: id(), path: "open/a.txt" })).toMatchObject({
      status: "completed",
    });
  });
});

describe("commands and plugin files", () => {
  it("refuses a command whose working directory is denied, not one beside it", async () => {
    const { root } = await fixture(["secret"]);
    expect(commandSafety(action(join(root, "secret"))).refusal).toContain(DENIED_PATH_REASON);
    expect(commandSafety(action(join(root, "secret/deep"))).refusal).toContain(DENIED_PATH_REASON);
    expect(commandSafety(action(join(root, "open"))).refusal).toBeUndefined();
  });

  it("refuses a plugin workspace write and a network file in a denied folder", async () => {
    const { root } = await fixture(["secret"]);
    const context = { assertCurrent() {} } as unknown as EffectBackendContext;
    const write = (path: string) =>
      createWriteBackend(root)
        .prepare({ kind: "workspace.write", path, expectedDigest: null, newText: "x\n" }, context)
        .then((prepared) => prepared.dispatch());
    await expect(write("secret/new.txt")).rejects.toThrow("path-denied");
    await expect(write("open/new.txt")).resolves.toBeDefined();
    expect(workspaceFile(root, join(root, "secret/dump.bin"))).toBeUndefined();
    expect(workspaceFile(root, join(root, "open/dump.bin"))).toBe(join(root, "open/dump.bin"));
  });
});
