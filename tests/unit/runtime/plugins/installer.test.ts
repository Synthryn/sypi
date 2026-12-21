import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fs, {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
  linkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Header, createSync } from "tar";
import { expect, it } from "vitest";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { stageLocalArtifact } from "../../../../packages/runtime/src/plugins/installer.ts";

const writable = (path: string) => {
  if (lstatSync(path).isDirectory()) {
    chmodSync(path, 0o700);
    for (const name of readdirSync(path)) writable(join(path, name));
  }
};
it("immutable staging reuses identical bytes and rejects duplicate paths beside a permitted archive", () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-staging-")));
  const source = join(root, "source");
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
  const artifactPath = join(root, "package.tgz");
  const input = (files: string[]) => {
    createSync({ cwd: source, file: artifactPath, gzip: true }, files);
    return {
      artifactPath,
      stagingDirectory: join(root, "staged"),
      review: {
        sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
        manifest,
      },
    };
  };
  try {
    expect(() =>
      stageLocalArtifact(input(["plugin-manifest.json", "plugin-manifest.json"])),
    ).toThrow("duplicate archive path");
    linkSync(join(source, "plugin-manifest.json"), join(source, "hardlink"));
    expect(() => stageLocalArtifact(input(["plugin-manifest.json", "hardlink"]))).toThrow(
      "links and special entries",
    );
    const synthetic = (names: string[]) => {
      const blocks: Uint8Array[] = [];
      for (const path of names) {
        const header = new Header({ path, type: "File", size: 0, mode: 0o600 });
        header.encode();
        if (!header.block) throw new Error("Tar header was not encoded");
        blocks.push(header.block);
      }
      writeFileSync(artifactPath, gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)])));
      return {
        artifactPath,
        stagingDirectory: join(root, "staged"),
        review: {
          sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
          manifest,
        },
      };
    };
    for (const names of [
      ["worker.js", "WORKER.JS"],
      ["é.js", "e\u0301.js"],
      ["ß.js", "ẞ.js"],
      ["Σ.js", "ς.js"],
      ["K.js", "k.js"],
      ["ſ.js", "s.js"],
      ["ﬀ.js", "ff.js"],
      ["ẞ/worker.js", "ß/other.js"],
      // Conservative preflight also rejects dotless I, even on filesystems that distinguish it.
      ["ı.js", "I.js"],
      ["a", "a/worker.js"],
      ["a/worker.js", "a"],
      ["A/worker.js", "a/other.js"],
    ])
      expect(() => stageLocalArtifact(synthetic(names))).toThrow("filesystem-equivalent");
    writeFileSync(join(source, "worker"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(source, "worker"), 0o755);
    let valid = input(["plugin-manifest.json", "worker"]);
    const originalRead = fs.readSync;
    let largestRead = 0;
    let grew = false;
    fs.readSync = ((
      fd: number,
      buffer: Buffer,
      offset: number,
      length: number,
      position: number | null,
    ) => {
      largestRead = Math.max(largestRead, length);
      if (!grew) {
        grew = true;
        fs.appendFileSync(artifactPath, Buffer.alloc(32 * 1024 * 1024));
      }
      return originalRead(fd, buffer, offset, length, position);
    }) as typeof fs.readSync;
    syncBuiltinESMExports();
    try {
      expect(() => stageLocalArtifact(valid)).toThrow("archive size limit");
      expect(largestRead).toBeLessThanOrEqual(64 * 1024);
    } finally {
      fs.readSync = originalRead;
      syncBuiltinESMExports();
    }
    valid = input(["plugin-manifest.json", "worker"]);
    const originalRename = fs.renameSync;
    let publishedSealed = false;
    const originalGetuid = process.getuid;
    if (!originalGetuid) throw new Error("This owner-mode control requires getuid");
    const originalChown = fs.chownSync;
    const originalFchown = fs.fchownSync;
    let ownershipChanges = 0;
    process.getuid = () => 0;
    fs.chownSync = () => {
      ownershipChanges += 1;
    };
    fs.fchownSync = () => {
      ownershipChanges += 1;
    };
    fs.renameSync = (from, to) => {
      expect(lstatSync(join(String(from), "package")).mode & 0o7777).toBe(0o500);
      expect(lstatSync(join(String(from), "package", "worker")).mode & 0o7777).toBe(0o500);
      publishedSealed = true;
      originalRename(from, to);
    };
    syncBuiltinESMExports();
    let directory: string;
    try {
      directory = stageLocalArtifact(valid);
      expect(publishedSealed).toBe(true);
      expect(ownershipChanges).toBe(0);
    } finally {
      fs.renameSync = originalRename;
      process.getuid = originalGetuid;
      fs.chownSync = originalChown;
      fs.fchownSync = originalFchown;
      syncBuiltinESMExports();
    }
    expect(stageLocalArtifact(valid)).toBe(directory);
    expect(JSON.parse(readFileSync(join(directory, "plugin-manifest.json"), "utf8"))).toEqual(
      manifest,
    );
    expect(lstatSync(join(directory, "plugin-manifest.json")).mode & 0o222).toBe(0);
    expect(lstatSync(directory).mode & 0o7777).toBe(0o500);
    expect(lstatSync(join(directory, "worker")).mode & 0o7777).toBe(0o500);
    expect(spawnSync(join(directory, "worker"), [], { timeout: 2000 }).status).toBe(0);
    chmodSync(join(directory, "worker"), 0o400);
    expect(() => stageLocalArtifact(valid)).toThrow("immutable staged package differs");
    chmodSync(join(directory, "worker"), 0o500);
    chmodSync(directory, 0o700);
    expect(() => stageLocalArtifact(valid)).toThrow("immutable staged package differs");
    chmodSync(directory, 0o500);
    chmodSync(directory, 0o700);
    chmodSync(join(directory, "plugin-manifest.json"), 0o600);
    writeFileSync(join(directory, "plugin-manifest.json"), "{}");
    chmodSync(join(directory, "plugin-manifest.json"), 0o400);
    chmodSync(directory, 0o500);
    expect(() => stageLocalArtifact(valid)).toThrow("immutable staged package differs");
  } finally {
    writable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
