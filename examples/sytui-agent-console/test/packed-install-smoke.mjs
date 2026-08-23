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
  "packages/sytui-testing",
  "packages/sytui-ui",
  "packages/sytui",
  "examples/sytui-agent-console",
];
const TYPESCRIPT_CLI = path.resolve(repositoryDirectory, "node_modules/typescript/bin/tsc");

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

async function assertFixtureContract() {
  const packageFile = JSON.parse(
    await readFile(path.join(exampleDirectory, "package.json"), "utf8"),
  );
  if (packageFile.dependencies?.sytui !== "0.0.0") {
    throw new Error("agent-console runtime must depend on the public sytui package");
  }
  if (Object.hasOwn(packageFile.dependencies ?? {}, "@sytui/ui")) {
    throw new Error("agent-console must not depend directly on the internal @sytui/ui package");
  }
  if (packageFile.devDependencies?.["@sytui/testing"] !== "0.0.0") {
    throw new Error("agent-console testing helpers must remain development-only");
  }

  const manifest = JSON.parse(
    await readFile(path.join(exampleDirectory, "sytui.manifest.json"), "utf8"),
  );
  if (
    JSON.stringify(manifest.publicImports) !==
    JSON.stringify(["@sytui/testing", "sytui", "sytui/ui"])
  ) {
    throw new Error("agent-console manifest must name only public SyTUI roots");
  }
  if (Object.hasOwn(manifest, "artifactDigest")) {
    throw new Error("agent-console manifest must not claim an unverified artifact digest");
  }
}

async function assertTypoPropRejected(temporaryDirectory) {
  const probePath = path.join(temporaryDirectory, "typed-probe.ts");
  const configPath = path.join(temporaryDirectory, "typed-probe.tsconfig.json");
  await writeFile(
    probePath,
    'import { Text } from "sytui/ui";\n\nText({ text: "valid", typoProp: true });\n',
  );
  await writeFile(
    configPath,
    `${JSON.stringify(
      {
        compilerOptions: {
          exactOptionalPropertyTypes: true,
          forceConsistentCasingInFileNames: true,
          module: "NodeNext",
          moduleResolution: "NodeNext",
          noEmit: true,
          strict: true,
          target: "ES2024",
          types: [],
        },
        include: ["typed-probe.ts"],
      },
      null,
      2,
    )}\n`,
  );
  try {
    await execFileAsync(
      process.execPath,
      [TYPESCRIPT_CLI, "--project", configPath, "--pretty", "false"],
      {
        cwd: temporaryDirectory,
        maxBuffer: 1_000_000,
      },
    );
  } catch (error) {
    const details =
      error instanceof Error
        ? `${error.message}\n${error.stdout ?? ""}\n${error.stderr ?? ""}`
        : String(error);
    if (/typed-probe\.ts/u.test(details) && /\bTS\d{4}\b/u.test(details)) return;
    throw new Error(`packed consumer typo-prop check failed unexpectedly: ${details}`, {
      cause: error,
    });
  }
  throw new Error("packed consumer accepted an unknown Text prop");
}

async function main() {
  const startedAt = performance.now();
  await assertFixtureContract();
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "sytui-agent-console-pack-"));
  try {
    const archiveEntries = await Promise.all(
      packageDirectories.map(async (directory) => {
        const packageFile = JSON.parse(
          await readFile(path.join(repositoryDirectory, directory, "package.json"), "utf8"),
        );
        return [packageFile.name, await pack(directory, temporaryDirectory)];
      }),
    );
    const archives = new Map(archiveEntries);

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
      import { createAgentConsoleModel } from "@example/sytui-agent-console";
      import { testRender } from "@sytui/testing";
      import { Text } from "sytui/ui";
      import { createAppSource } from "sytui";

      for (const value of [createAgentConsoleModel, testRender, Text, createAppSource]) {
        if (typeof value !== "function") throw new Error("packed public export is not callable");
      }
      const model = createAgentConsoleModel();
      const renderer = testRender(shiftSceneIds(model.source, 9_000n), {
        actions: model.actions,
        viewport: { columns: 80, rows: 24 },
      });
      if (renderer.scene.nodes.length === 0 || !renderer.screen.text.includes("agent console")) {
        throw new Error("packed consumer did not render a semantic surface");
      }
      const keyboard = await renderer.user.keyboard("Enter");
      if (!keyboard.ok || !model.source.getSnapshot().paletteOpen) {
        throw new Error("packed consumer keyboard dispatch did not open the palette");
      }
      const close = await renderer.user.keyboard("Escape");
      if (!close.ok || model.source.getSnapshot().paletteOpen) {
        throw new Error("packed consumer keyboard dispatch did not close the palette");
      }
      const dialogButton = renderer.screen.getByRole("button", {
        name: "open confirmation dialog",
      });
      const dialogNodeId = dialogButton.nodeId;
      if (dialogNodeId === null) throw new Error("packed consumer dialog button was not identified");
      const dialogRegion = renderer.output.interaction.hitRegions.find(
        (region) =>
          region.ownerId.toString() === dialogNodeId || region.targetId.toString() === dialogNodeId,
      );
      if (dialogRegion === undefined) throw new Error("packed consumer dialog button was not rendered");
      const pointer = await renderer.user.click(
        dialogRegion.rect.column,
        dialogRegion.rect.row,
      );
      if (!pointer.ok || !model.controllers.dialog.snapshot.open) {
        throw new Error("packed consumer pointer dispatch did not open the dialog");
      }
      const invalidKeyboard = await renderer.user.keyboard("");
      if (invalidKeyboard.ok || invalidKeyboard.error.code !== "component-test-invalid-input") {
        throw new Error("packed consumer did not expose a typed keyboard input error");
      }
      model.appendStreamChunk("packed\\n");
      model.flushStream();
      const transcript = model.controllers.transcript.snapshot;
      if (transcript.entries.at(-1)?.content !== "packed") {
        throw new Error("packed consumer did not append stream content");
      }
      if (model.source.getSnapshot().streamEntries !== transcript.entries.length) {
        throw new Error("packed consumer did not append stream content");
      }
      if (!renderer.dispose().ok) throw new Error("packed consumer renderer did not dispose");
      model.dispose();
      const disposedAppend = model.controllers.transcript.append({
        id: "after-dispose",
        content: "discarded",
        kind: "plain",
        role: "assistant",
      });
      if (disposedAppend.ok || disposedAppend.error.code !== "controller-disposed") {
        throw new Error("packed consumer did not expose a typed disposed-controller error");
      }

      function shiftSceneIds(source, offset) {
        return {
          getSnapshot: () => source.getSnapshot(),
          subscribe: (listener) => source.subscribe(listener),
          render: (state, context) => shiftElementIds(source.render(state, context), offset),
          dispose: () => undefined,
        };
      }

      function shiftElementIds(element, offset) {
        const id = element.props.id;
        const semantics = element.props.semantics;
        const shiftedSemantics =
          semantics !== null && typeof semantics === "object" &&
          Array.isArray(semantics.relationships)
            ? {
                ...semantics,
                relationships: semantics.relationships.map((relationship) =>
                  typeof relationship === "bigint" ? relationship + offset : relationship,
                ),
              }
            : semantics;
        const props = {
          ...element.props,
          ...(typeof id === "bigint" ? { id: id + offset } : {}),
          ...(shiftedSemantics === undefined ? {} : { semantics: shiftedSemantics }),
        };
        return {
          ...element,
          props,
          children: element.children.map((child) => shiftElementIds(child, offset)),
        };
      }
    `;
    const probePath = path.join(temporaryDirectory, "probe.mjs");
    await writeFile(probePath, probe);
    await execFileAsync("node", [probePath], { cwd: temporaryDirectory, maxBuffer: 1_000_000 });
    await assertTypoPropRejected(temporaryDirectory);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  const elapsedMs = Math.round(performance.now() - startedAt);
  process.stdout.write(
    `sytui: packed public consumer gate passed (${String(elapsedMs)}ms; timing informational)\n`,
  );
}

await main();
