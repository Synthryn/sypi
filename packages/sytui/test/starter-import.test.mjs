import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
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
  "sytui-testing",
  "sytui",
]);
const localToolPackages = Object.freeze([
  "node_modules/typescript",
  "node_modules/@types/node",
  "node_modules/undici-types",
  `node_modules/@typescript/typescript-${process.platform}-${process.arch}`,
]);

async function runWithEof(command, arguments_, options) {
  const child = spawn(command, arguments_, {
    ...options,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdin.end();
  const timeout = setTimeout(() => child.kill("SIGTERM"), 10_000);
  const result = await new Promise((_resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => {
      clearTimeout(timeout);
      _resolve({ code, signal });
    });
  });
  assert.equal(result.code, 0, `${command} exited with ${result.code ?? result.signal}: ${stderr}`);
  return { stderr, stdout };
}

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

test("compiled sytui starter command exposes successful help and version", async () => {
  const help = await execFileAsync(process.execPath, [
    join(packageRoot, "dist", "cli.js"),
    "--help",
  ]);
  assert.match(help.stdout, /usage: sytui starter/u);
  const version = await execFileAsync(process.execPath, [
    join(packageRoot, "dist", "cli.js"),
    "--version",
  ]);
  assert.equal(version.stdout.trim(), "0.0.0");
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

test("generated app follows the documented offline packed-package runbook", async () => {
  const root = await mkdtemp(join(tmpdir(), "sytui-starter-packed-"));
  const packDirectory = join(root, "packs");
  const cacheDirectory = join(root, "npm-cache");
  await mkdir(packDirectory);
  await mkdir(cacheDirectory);
  try {
    const destination = join(root, "packed-app");
    const starter = await import("sytui/starter");
    starter.generateSytuiStarter({ directory: destination, name: "packed-app" });
    const readme = await readFile(join(destination, "README.md"), "utf8");
    assert.match(readme, /npm install --offline --ignore-scripts/u);
    assert.match(readme, /--package-lock=false --no-save "\$PACK_DIR"\/sytui-\*\.tgz/u);
    assert.match(readme, /npm --prefix "\$SYPI_ROOT\/packages\/\$package" run build --silent/u);
    assert.doesNotMatch(readme, /^npm install$/mu);

    await buildLocalRuntimePackages();
    const archives = await packLocalPackages(packDirectory, cacheDirectory);
    await execFileAsync(
      "npm",
      [
        "install",
        "--offline",
        "--cache",
        cacheDirectory,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--package-lock=false",
        "--no-save",
        ...archives,
      ],
      {
        cwd: destination,
        maxBuffer: 1_000_000,
      },
    );
    await execFileAsync(
      "npm",
      ["--offline", "--cache", cacheDirectory, "run", "check", "--silent"],
      {
        cwd: destination,
        maxBuffer: 1_000_000,
      },
    );
    const started = await runWithEof(
      "npm",
      ["--offline", "--cache", cacheDirectory, "run", "start", "--silent"],
      { cwd: destination },
    );
    assert.match(started.stdout, /sytui starter/u);
    assert.equal(existsSync(join(destination, "dist", "app.js")), true);
    assert.equal(existsSync(join(destination, "dist", "main.js")), true);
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

async function packLocalPackages(destination, cacheDirectory) {
  const directories = [
    ...localRuntimePackages.map((name) => join("packages", name)),
    ...localToolPackages,
  ];
  const archives = [];
  for (const directory of directories) {
    const packageDirectory = resolve(repositoryRoot, directory);
    if (!existsSync(join(packageDirectory, "package.json"))) {
      throw new Error(`missing local package for starter smoke: ${directory}`);
    }
    const result = await execFileAsync(
      "npm",
      [
        "pack",
        "--offline",
        "--ignore-scripts",
        "--pack-destination",
        destination,
        "--cache",
        cacheDirectory,
        "--json",
        "--loglevel=error",
      ],
      {
        cwd: packageDirectory,
        maxBuffer: 1_000_000,
      },
    );
    const records = JSON.parse(result.stdout);
    const filename = records[0]?.filename;
    if (typeof filename !== "string") {
      throw new Error(`npm pack did not return an archive for ${directory}`);
    }
    archives.push(join(destination, filename));
  }
  return archives;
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
