import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSync } from "tar";
import { expect, it } from "vitest";
import { stageLocalArtifact } from "../../../../packages/runtime/src/plugins/installer.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";

it("verifies a staged package on Windows by its read-only flag and content, not folder modes", () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-staging-win-"));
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
  createSync({ cwd: source, file: artifactPath, gzip: true }, ["plugin-manifest.json"]);
  const input = {
    artifactPath,
    stagingDirectory: join(root, "staged"),
    review: {
      sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
      manifest,
    },
  };
  let staged: string | undefined;
  try {
    staged = stageLocalArtifact({ ...input, platform: "win32" });
    // What Windows reports for a folder, whatever chmod asked for.
    chmodSync(staged, 0o700);
    expect(stageLocalArtifact({ ...input, platform: "win32" })).toBe(staged);
    expect(() => stageLocalArtifact({ ...input, platform: "linux" })).toThrow("differs");
    const file = join(staged, "plugin-manifest.json");
    chmodSync(file, 0o600);
    expect(() => stageLocalArtifact({ ...input, platform: "win32" })).toThrow("differs");
    writeFileSync(file, "{}");
    chmodSync(file, 0o400);
    expect(() => stageLocalArtifact({ ...input, platform: "win32" })).toThrow("differs");
  } finally {
    if (staged) {
      chmodSync(join(staged, ".."), 0o700);
      chmodSync(staged, 0o700);
    }
    rmSync(root, { recursive: true, force: true });
  }
});
