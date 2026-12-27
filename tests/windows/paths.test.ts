import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, win32 } from "node:path";
import { create } from "tar";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PluginManifest } from "../../packages/protocol/src/schemas/plugin-manifest.ts";
import { createOriginalStore } from "../../packages/runtime/src/artifacts/originals.ts";
import { stageLocalArtifact } from "../../packages/runtime/src/plugins/installer.ts";
import { realPath } from "../../packages/protocol/src/real-path.ts";
import { openJournal } from "../../packages/runtime/src/storage/journal.ts";
import { isDeniedPath, setDeniedPaths } from "../../packages/runtime/src/tools/denied-paths.ts";
import { createManagedFileTools } from "../../packages/runtime/src/tools/managed-files.ts";

const windows = process.platform === "win32";

/** The 8.3 name the volume gave a folder, asked of `cmd` with the path in a variable. */
function shortName(path: string): string {
  const system = process.env["SystemRoot"] ?? "C:\\Windows";
  const short = spawnSync(
    join(system, "System32", "cmd.exe"),
    ["/d", "/c", 'for %I in ("%SYPI_PROBE%") do @echo %~sI'],
    { env: { ...process.env, SYPI_PROBE: path }, encoding: "utf8", windowsVerbatimArguments: true },
  ).stdout.trim();
  return basename(short);
}

describe.skipIf(!windows)("Windows paths (skipped: needs a real Windows file system)", () => {
  let temporary = "";
  let root = "";
  let journal: Awaited<ReturnType<typeof openJournal>>;
  let tools: Awaited<ReturnType<typeof createManagedFileTools>>;
  let calls = 0;
  const id = () => `call-${(calls += 1)}`;

  beforeAll(async () => {
    temporary = mkdtempSync(join(realpathSync.native(tmpdir()), "sypi-paths-"));
    root = join(temporary, "workspace");
    mkdirSync(join(root, "Secret Folder"), { recursive: true });
    mkdirSync(join(root, "open"));
    writeFileSync(join(root, "Secret Folder", "key.txt"), "bravo\n");
    writeFileSync(join(root, "open", "a.txt"), "alpha\n");
    symlinkSync(join(root, "Secret Folder"), join(root, "link"), "junction");
    setDeniedPaths(["Secret Folder"], root);
    const scope = {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      clientId: "client",
      submissionId: "submission",
    };
    journal = await openJournal(join(temporary, "journal.sqlite"));
    await journal.admit({ scope, payload: { message: "go" } });
    tools = await createManagedFileTools({
      root,
      scope,
      journal,
      execution: { profileId: "p", runId: "paths-run", generation: "g", configRevision: "c" },
      policy: { grants: [{ id: "g", directory: ".", operations: ["read", "edit", "write"] }] },
      originalStore: createOriginalStore({
        directory: join(temporary, "originals"),
        scope,
        journal,
      }),
      owner: {
        requestEdit: async () => undefined,
        requestWrite: async () => undefined,
        isRevokedNow: () => false,
        isRevoked: () => false,
      },
    });
  });

  afterAll(async () => {
    setDeniedPaths([], process.cwd());
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  });

  // Without this, a refusal below could be the tools failing on every file.
  it("gives one path for a folder however its name is typed", () => {
    const folder = join(root, "Secret Folder");
    expect(realPath(folder)).toBe(folder);
    expect(realPath(folder.toUpperCase())).toBe(folder);
    const short = shortName(folder);
    expect(short).toMatch(/~\d/u);
    expect(realPath(join(root, short))).toBe(folder);
  });

  it("reads, searches and reaches write approval for a file that is not denied", async () => {
    expect(await tools.read({ callId: id(), path: "open/a.txt" })).toMatchObject({
      status: "completed",
      text: "alpha\n",
    });
    expect(
      await tools.search({
        callId: id(),
        path: "open/a.txt",
        query: "alpha",
        range: { offset: 0, length: 100 },
        maxResults: 5,
      }),
    ).toMatchObject({ status: "completed" });
    // No one approves here, so a write that passes the path checks ends at approval.
    expect(
      await tools.write?.({
        callId: id(),
        path: "open/new.txt",
        mode: "create",
        expectedRevision: null,
        content: "new\n",
      }),
    ).toMatchObject({ status: "denied", reason: "approval" });
  });

  it("refuses to read, write or search the denied file in any spelling", async () => {
    const short = shortName(join(root, "Secret Folder"));
    expect(short, "this volume makes no 8.3 names, so that spelling is untested").toContain("~");
    const inside = join(root, "Secret Folder", "key.txt");
    const spellings = [
      "Secret Folder/key.txt",
      "SECRET FOLDER/KEY.TXT",
      `${short}/key.txt`,
      "link/key.txt",
      "Secret Folder/key.txt::$DATA",
      "Secret Folder/key.txt:stream",
      `\\\\?\\${inside}`,
      `\\\\.\\${inside}`,
      "Secret Folder./key.txt",
    ];
    for (const path of spellings) {
      expect(isDeniedPath(win32.isAbsolute(path) ? path : `${root}\\${path}`), path).toBe(true);
      const attempts = [
        () => tools.read({ callId: id(), path }),
        () =>
          tools.write?.({
            callId: id(),
            path,
            mode: "replace",
            expectedRevision: `sha256:${createHash("sha256").update("bravo\n").digest("hex")}`,
            content: "changed\n",
          }),
        () =>
          tools.search({
            callId: id(),
            path,
            query: "bravo",
            range: { offset: 0, length: 100 },
            maxResults: 5,
          }),
      ];
      for (const attempt of attempts) {
        // A refusal is a rejected result or a thrown error; "denied" would mean the path passed.
        const result: unknown = await Promise.resolve()
          .then(attempt)
          .catch(() => ({ status: "rejected" }));
        expect(result, path).toMatchObject({ status: "rejected" });
        expect(JSON.stringify(result), path).not.toContain("bravo");
      }
    }
    expect(readFileSync(inside, "utf8")).toBe("bravo\n");
  });

  it("stages a plugin package and verifies it again", async () => {
    const source = join(temporary, "package");
    mkdirSync(source);
    const manifest: PluginManifest = {
      manifestVersion: 1,
      identity: {
        origin: "https://plugins.example",
        id: "sample",
        version: "1.0.0",
        digest: `sha256:${"a".repeat(64)}`,
      },
      hostProtocol: "1.x",
      platforms: ["darwin-arm64"],
      dependencies: [],
      entry: { kind: "process", command: "./worker", args: [] },
      runtimes: [],
      commands: [],
      tools: [],
      hooks: [],
      ui: { portable: true, surfaces: [] },
      state: { schema: 1, concurrentGenerationWrites: false },
      requestedCapabilities: [],
      impact: {
        staticPrompt: [],
        conditionalPrompt: [],
        modelCalls: { beforeInvocation: "none", afterInvocation: "none" },
        contextBytes: { status: "unknown" },
        tokens: { status: "unknown" },
      },
    };
    writeFileSync(join(source, "plugin-manifest.json"), JSON.stringify(manifest));
    writeFileSync(join(source, "worker"), "worker\n");
    const artifactPath = join(temporary, "package.tgz");
    await create({ cwd: source, file: artifactPath, gzip: true }, [
      "plugin-manifest.json",
      "worker",
    ]);
    const input = {
      artifactPath,
      stagingDirectory: join(temporary, "staged"),
      review: {
        sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
        manifest,
      },
    };
    const staged = stageLocalArtifact(input);
    expect(stageLocalArtifact(input)).toBe(staged);
  });
});
