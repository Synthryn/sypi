import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";

const execFileAsync = promisify(execFile);
const exampleDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repositoryDirectory = path.resolve(exampleDirectory, "../..");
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
  "examples/sytui-showcase",
];

async function pack(directory, destination) {
  const result = await execFileAsync(
    "npm",
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json"],
    {
      cwd: path.join(repositoryDirectory, directory),
      env: {
        ...process.env,
        npm_config_cache: path.join(destination, "npm-cache", directory.replaceAll("/", "-")),
      },
      maxBuffer: 1_000_000,
    },
  );
  const records = JSON.parse(result.stdout);
  const filename = records[0]?.filename;
  if (typeof filename !== "string") throw new Error(`npm pack did not archive ${directory}`);
  return path.join(destination, filename);
}

async function main() {
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "sytui-showcase-pack-"));
  try {
    const archives = new Map();
    for (const directory of packageDirectories) {
      const packageFile = JSON.parse(
        await readFile(path.join(repositoryDirectory, directory, "package.json"), "utf8"),
      );
      archives.set(packageFile.name, await pack(directory, temporaryDirectory));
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

    const probe = `
      import { createShowcaseModel } from "@example/sytui-showcase";
      import { testRender } from "@sytui/testing";
      import { Button, ResponsiveShell } from "sytui/ui";
      import { createApp } from "sytui";

      for (const value of [createShowcaseModel, testRender, Button, ResponsiveShell, createApp]) {
        if (typeof value !== "function") throw new Error("packed public export is not callable");
      }
      const model = createShowcaseModel();
      const renderer = testRender(model.source, {
        actions: model.actions,
        viewport: { columns: 20, rows: 16 },
      });
      if (!renderer.screen.text.includes("SyTUI showcase")) {
        throw new Error("packed consumer did not render the showcase shell");
      }
      const button = renderer.screen.getByRole("button", { name: "open catalogue navigation" });
      const nodeId = button.nodeId;
      if (nodeId === null) throw new Error("packed consumer button has no semantic ID");
      const region = renderer.output.interaction.hitRegions.find(
        (candidate) => candidate.ownerId.toString() === nodeId || candidate.targetId.toString() === nodeId,
      );
      if (region === undefined) throw new Error("packed consumer button is not hit-testable");
      const pointer = await renderer.user.click(region.rect.column, region.rect.row);
      if (!pointer.ok || !model.source.getSnapshot().drawerOpen) {
        throw new Error("packed consumer pointer route did not open the drawer");
      }
      const keyboard = await renderer.user.keyboard("Escape");
      if (!keyboard.ok || model.source.getSnapshot().drawerOpen) {
        throw new Error("packed consumer keyboard route did not close the drawer");
      }
      if (!renderer.dispose().ok) throw new Error("packed consumer renderer did not dispose");
      model.dispose();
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
  process.stdout.write("sytui: showcase packed consumer passed\n");
}

await main();
