import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const execFileAsync = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(packageRoot, "../..");
const localRuntimePackages = Object.freeze([
  "sytui-spec",
  "sytui-core",
  "sytui-controllers",
  "sytui-host-node",
  "sytui-jsx",
  "sytui-primitives",
  "sytui-ui",
  "sytui",
]);

test("compiled starter subpath exports the deterministic generator", async () => {
  const starter = await import("sytui/starter");
  assert.equal(typeof starter.generateSytuiStarter, "function");
  assert.equal(starter.createSytuiStarter, starter.generateSytuiStarter);

  const root = await mkdtemp(join(tmpdir(), "sytui-starter-import-"));
  try {
    const destination = join(root, "generated");
    const result = starter.generateSytuiStarter({
      directory: destination,
      name: "generated-app",
    });
    assert.equal(result.packageName, "generated-app");
    assert.equal(
      (await readFile(join(destination, "src", "main.tsx"), "utf8")).includes("runApp"),
      true,
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("compiled sytui starter command creates an app without installing anything", async () => {
  const root = await mkdtemp(join(tmpdir(), "sytui-starter-cli-"));
  try {
    const destination = join(root, "cli-app");
    const { stdout } = await execFileAsync(process.execPath, [
      join(packageRoot, "dist", "cli.js"),
      "starter",
      destination,
      "--name",
      "cli-app",
    ]);
    assert.match(stdout, /sytui starter: created cli-app/u);
    const manifest = JSON.parse(await readFile(join(destination, "package.json"), "utf8"));
    assert.equal(manifest.name, "cli-app");
    assert.equal(manifest.private, true);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("generated app builds and imports in a clean temporary directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "sytui-starter-build-"));
  try {
    const destination = join(root, "generated-app");
    const starter = await import("sytui/starter");
    starter.generateSytuiStarter({ directory: destination, name: "generated-app" });
    await ensureLocalRuntimePackages();
    await linkLocalRuntimePackages(destination);

    await execFileAsync(
      process.execPath,
      [resolve(repositoryRoot, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"],
      {
        cwd: destination,
        maxBuffer: 1_000_000,
      },
    );
    const app = await import(pathToFileURL(join(destination, "dist", "app.js")).href);
    assert.equal(typeof app.source.render, "function");
    const rootElement = app.source.render(app.source.getSnapshot(), {
      viewport: { columns: 20, rows: 8 },
    });
    assert.equal(rootElement.kind, "view");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

async function buildLocalRuntimePackages() {
  for (const packageDirectory of localRuntimePackages) {
    await execFileAsync(
      "npm",
      ["--prefix", join(repositoryRoot, "packages", packageDirectory), "run", "build", "--silent"],
      {
        cwd: repositoryRoot,
        maxBuffer: 1_000_000,
      },
    );
  }
}

async function ensureLocalRuntimePackages() {
  const missing = localRuntimePackages.some(
    (packageDirectory) =>
      !existsSync(join(repositoryRoot, "packages", packageDirectory, "dist", "index.js")),
  );
  if (missing) await buildLocalRuntimePackages();
}

async function linkLocalRuntimePackages(destination) {
  const nodeModules = join(destination, "node_modules");
  const scopedModules = join(nodeModules, "@sytui");
  await mkdir(scopedModules, { recursive: true });
  for (const packageDirectory of localRuntimePackages) {
    const packageJson = JSON.parse(
      await readFile(join(repositoryRoot, "packages", packageDirectory, "package.json"), "utf8"),
    );
    const packageName = packageJson.name;
    const target = packageName.startsWith("@sytui/")
      ? join(scopedModules, packageName.slice("@sytui/".length))
      : join(nodeModules, packageName);
    await symlink(resolve(repositoryRoot, "packages", packageDirectory), target, "dir");
  }
  const typesDirectory = join(nodeModules, "@types");
  await mkdir(typesDirectory, { recursive: true });
  await symlink(
    resolve(repositoryRoot, "node_modules/@types/node"),
    join(typesDirectory, "node"),
    "dir",
  );
}
