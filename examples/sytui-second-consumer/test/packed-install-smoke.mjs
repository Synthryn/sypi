import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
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
  "examples/sytui-second-consumer",
];

const packageNames = new Map([
  ["@sytui/spec", "packages/sytui-spec"],
  ["@sytui/core", "packages/sytui-core"],
  ["@sytui/controllers", "packages/sytui-controllers"],
  ["@sytui/host-node", "packages/sytui-host-node"],
  ["@sytui/jsx", "packages/sytui-jsx"],
  ["@sytui/primitives", "packages/sytui-primitives"],
  ["@sytui/testing", "packages/sytui-testing"],
  ["@sytui/ui", "packages/sytui-ui"],
  ["sytui", "packages/sytui"],
  ["@example/sytui-second-consumer", "examples/sytui-second-consumer"],
]);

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
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "sytui-second-consumer-pack-"));
  try {
    const archives = new Map();
    for (const directory of packageDirectories) {
      const packageJson = JSON.parse(
        await readFile(path.join(repositoryDirectory, directory, "package.json"), "utf8"),
      );
      archives.set(packageJson.name, await pack(directory, temporaryDirectory));
    }

    const dependencies = Object.fromEntries(
      [...packageNames].map(([name]) => [name, `file:${archives.get(name)}`]),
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

    const probe = `
      import { createPublicDashboardConsumer } from "@example/sytui-second-consumer";
      import { createApp } from "sytui";
      import { Button, Navbar, ResponsiveShell } from "@sytui/ui";

      for (const value of [createApp, Button, Navbar, ResponsiveShell]) {
        if (typeof value !== "function") throw new Error("packed public export is not callable");
      }
      const consumer = createPublicDashboardConsumer();
      const snapshot = consumer.snapshot();
      if (snapshot.tabs.activeIndex !== 0) throw new Error("packed consumer did not initialize");
      consumer.source.render(snapshot, { viewport: { columns: 80, rows: 24 } });
      consumer.dispose();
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
