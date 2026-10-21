import { createHash } from "node:crypto";
import {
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
import { c } from "tar";
import { expect, it } from "vitest";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { stageLocalArtifact } from "./installer.ts";

const writable = (path: string) => {
  if (lstatSync(path).isDirectory()) {
    chmodSync(path, 0o700);
    for (const name of readdirSync(path)) writable(join(path, name));
  }
};
it("immutable staging reuses identical bytes and rejects duplicate paths beside a permitted archive", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-staging-")));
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
    entry: { kind: "declarative" },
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
    c({ cwd: source, file: artifactPath, gzip: true, sync: true }, files);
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
    const valid = input(["plugin-manifest.json"]);
    const directory = stageLocalArtifact(valid);
    expect(stageLocalArtifact(valid)).toBe(directory);
    expect(JSON.parse(readFileSync(join(directory, "plugin-manifest.json"), "utf8"))).toEqual(
      manifest,
    );
    expect(lstatSync(join(directory, "plugin-manifest.json")).mode & 0o222).toBe(0);
    chmodSync(directory, 0o700);
    chmodSync(join(directory, "plugin-manifest.json"), 0o600);
    writeFileSync(join(directory, "plugin-manifest.json"), "{}");
    expect(() => stageLocalArtifact(valid)).toThrow("immutable staged package differs");
  } finally {
    writable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
