import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const execFileAsync = promisify(execFile);
const consumerDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repositoryDirectory = path.resolve(consumerDirectory, "../..");
const packageDirectories = [
  "packages/sytui-spec",
  "packages/sytui-core",
  "packages/sytui-controllers",
  "packages/sytui-host-node",
  "packages/sytui-jsx",
  "packages/sytui-primitives",
  "packages/sytui-testing",
  "packages/sytui-ui",
  "packages/sytui",
  "examples/sytui-third-party",
];

async function pack(directory, destination) {
  const result = await execFileAsync(
    "npm",
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json"],
    {
      cwd: path.join(repositoryDirectory, directory),
      env: { ...process.env, npm_config_cache: path.join(destination, "npm-cache") },
      maxBuffer: 1_000_000,
    },
  );
  const records = JSON.parse(result.stdout);
  const filename = records[0]?.filename;
  if (typeof filename !== "string") {
    throw new Error(`npm pack did not return an archive for ${directory}`);
  }
  return path.join(destination, filename);
}

async function main() {
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "sytui-third-party-pack-"));
  try {
    const archives = new Map();
    for (const directory of packageDirectories) {
      const packageJson = JSON.parse(
        await readFile(path.join(repositoryDirectory, directory, "package.json"), "utf8"),
      );
      archives.set(packageJson.name, await pack(directory, temporaryDirectory));
    }

    const dependencies = Object.fromEntries(
      [...archives].map(([name, archive]) => [name, `file:${archive}`]),
    );
    await writeFile(
      path.join(temporaryDirectory, "package.json"),
      `${JSON.stringify({ private: true, type: "module", dependencies }, null, 2)}\n`,
    );
    await execFileAsync(
      "npm",
      [
        "install",
        "--ignore-scripts",
        "--offline",
        "--no-audit",
        "--no-fund",
        "--package-lock=false",
      ],
      {
        cwd: temporaryDirectory,
        env: { ...process.env, npm_config_cache: path.join(temporaryDirectory, "npm-cache") },
        maxBuffer: 1_000_000,
      },
    );

    const require = createRequire(import.meta.url);
    const manifestPath = require.resolve("@example/sytui-third-party-headless/manifest", {
      paths: [temporaryDirectory],
    });
    const packageRoot = path.dirname(manifestPath);
    const artifactSource = await readFile(path.join(packageRoot, "dist/index.js"), "utf8");
    const normalizedArtifact = artifactSource.replace(
      /THIRD_PARTY_ARTIFACT_DIGEST = "[0-9a-f]{64}"/u,
      `THIRD_PARTY_ARTIFACT_DIGEST = "${"0".repeat(64)}"`,
    );
    const artifactDigest = createHash("sha256").update(normalizedArtifact, "utf8").digest("hex");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    if (manifest.artifactDigest !== artifactDigest) {
      throw new Error("packed adapter artifact digest does not match normalized output bytes");
    }

    const probe = `
      import { createThirdPartyTerminalApp } from "@example/sytui-third-party-headless";
      import { createApp } from "sytui";
      import { Button } from "sytui/ui";

      for (const value of [createApp, Button, createThirdPartyTerminalApp]) {
        if (typeof value !== "function") throw new Error("packed public export is not callable");
      }
      const terminal = createThirdPartyTerminalApp({
        environment: { inputIsTTY: false, outputIsTTY: false },
      });
      if (terminal.snapshot().activated) throw new Error("packed consumer did not initialize");
      const closed = await terminal.app.close();
      if (closed.outcome !== "closed") throw new Error("packed consumer did not close");
    `;
    const probePath = path.join(temporaryDirectory, "probe.mjs");
    await writeFile(probePath, probe);
    await execFileAsync("node", [probePath], {
      cwd: temporaryDirectory,
      maxBuffer: 1_000_000,
    });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

await main();
