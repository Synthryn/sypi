import assert from "node:assert";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPOSITORY_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const TSGO = join(
  REPOSITORY_ROOT,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "tsgo.cmd" : "tsgo",
);
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const TAR = process.platform === "win32" ? "tar.exe" : "tar";

function commandError(name: string, stderr: string | null, stdout: string | null): Error {
  const details = stderr?.trim() || stdout?.trim() || "command failed without output";
  return new Error(`package exports: ${name} failed: ${details}`);
}

function packFilename(output: string): string {
  const parsed: unknown = JSON.parse(output);
  if (!Array.isArray(parsed) || parsed.length !== 1) {
    throw new Error("package exports: npm pack did not report one artifact");
  }
  const entry: unknown = parsed[0];
  if (
    entry === null ||
    typeof entry !== "object" ||
    !("filename" in entry) ||
    typeof entry.filename !== "string"
  ) {
    throw new Error("package exports: npm pack reported an invalid artifact");
  }
  return entry.filename;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function packedDependencies(value: unknown): Record<string, unknown> {
  if (!isRecord(value) || !isRecord(value.dependencies)) {
    throw new Error("package exports: packed metadata has invalid dependencies");
  }
  return value.dependencies;
}

function copyTuiPackageMetadata(stage: string): void {
  for (const name of ["package.json", "README.md", "LICENSE", "THIRD-PARTY-NOTICES"]) {
    cpSync(join(PACKAGE_ROOT, name), join(stage, name));
  }
}

function copyJsxPackageMetadata(stage: string): void {
  const jsxSource = join(REPOSITORY_ROOT, "packages", "sytui-jsx");
  for (const name of ["package.json", "README.md"]) {
    cpSync(join(jsxSource, name), join(stage, name));
  }
}

function buildPackage(source: string, stage: string): void {
  const build = spawnSync(
    TSGO,
    [
      "-p",
      join(source, "tsconfig.build.json"),
      "--outDir",
      join(stage, "dist"),
      "--declarationMap",
      "false",
      "--sourceMap",
      "false",
      "--pretty",
      "false",
    ],
    { encoding: "utf8" },
  );
  if (build.status !== 0) {
    throw commandError("package build", build.stderr, build.stdout);
  }
}

function packPackage(
  stage: string,
  artifacts: string,
  cache: string,
  env: NodeJS.ProcessEnv,
): string {
  const packed = spawnSync(
    NPM,
    [
      "pack",
      "--json",
      "--ignore-scripts",
      "--offline",
      "--cache",
      cache,
      "--pack-destination",
      artifacts,
    ],
    { cwd: stage, encoding: "utf8", env },
  );
  if (packed.status !== 0) throw commandError("npm pack", packed.stderr, packed.stdout);
  return join(artifacts, packFilename(packed.stdout));
}

function installPackedTarball(tarball: string, destination: string, extraction: string): void {
  mkdirSync(extraction, { recursive: true });
  const unpacked = spawnSync(TAR, ["-xzf", tarball, "-C", extraction], {
    encoding: "utf8",
  });
  if (unpacked.status !== 0) throw commandError("tar", unpacked.stderr, unpacked.stdout);
  renameSync(join(extraction, "package"), destination);
}

function assertIsolatedPackage(root: string): void {
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    const stat = lstatSync(path);
    assert.ok(!stat.isSymbolicLink(), `package exports: packed path is a symlink: ${path}`);
    if (stat.isDirectory()) {
      assertIsolatedPackage(path);
      continue;
    }
    if (!stat.isFile()) continue;
    const source = readFileSync(path, "utf8");
    assert.ok(
      !source.includes(REPOSITORY_ROOT),
      `package exports: packed file leaks a workspace path: ${path}`,
    );
  }
}

function installRuntimeDependencies(
  nodeModules: string,
  jsxTarball: string,
  workspace: string,
): void {
  const jsxTarget = join(nodeModules, "@sytui", "jsx");
  mkdirSync(join(nodeModules, "@sytui"), { recursive: true });
  installPackedTarball(jsxTarball, jsxTarget, join(workspace, "jsx-extracted"));
  assertIsolatedPackage(jsxTarget);
  for (const name of ["get-east-asian-width", "marked"]) {
    cpSync(join(REPOSITORY_ROOT, "node_modules", name), join(nodeModules, name), {
      recursive: true,
      dereference: true,
    });
  }
}

void describe("published package exports", () => {
  void it(
    "imports the package root and a component subpath without output",
    { timeout: 120_000 },
    () => {
      const workspace = mkdtempSync(join(tmpdir(), "sypi-tui-exports-"));
      try {
        const tuiStage = join(workspace, "tui-stage");
        const jsxStage = join(workspace, "jsx-stage");
        const artifacts = join(workspace, "artifacts");
        const installRoot = join(workspace, "install");
        const packageParent = join(installRoot, "node_modules", "@synthryn");
        mkdirSync(tuiStage, { recursive: true });
        mkdirSync(jsxStage, { recursive: true });
        mkdirSync(artifacts, { recursive: true });
        mkdirSync(packageParent, { recursive: true });

        buildPackage(PACKAGE_ROOT, tuiStage);
        copyTuiPackageMetadata(tuiStage);
        buildPackage(join(REPOSITORY_ROOT, "packages", "sytui-jsx"), jsxStage);
        copyJsxPackageMetadata(jsxStage);

        const npmEnv = { ...process.env, NO_COLOR: "1" };
        Reflect.deleteProperty(npmEnv, "FORCE_COLOR");
        const cache = join(workspace, "npm-cache");
        const tuiTarball = packPackage(tuiStage, artifacts, cache, npmEnv);
        const jsxTarball = packPackage(jsxStage, artifacts, cache, npmEnv);

        const tuiTarget = join(packageParent, "sypi-tui");
        installPackedTarball(tuiTarball, tuiTarget, join(workspace, "tui-extracted"));
        assertIsolatedPackage(tuiTarget);
        installRuntimeDependencies(join(installRoot, "node_modules"), jsxTarball, workspace);
        const packedMetadata: unknown = JSON.parse(
          readFileSync(join(tuiTarget, "package.json"), "utf8"),
        );
        assert.strictEqual(packedDependencies(packedMetadata)["@sytui/jsx"], "0.0.0");

        const imported = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "--eval",
            [
              'const root = await import("@synthryn/sypi-tui");',
              'const component = await import("@synthryn/sypi-tui/components/text");',
              'const jsxUrl = import.meta.resolve("@sytui/jsx");',
              'if (!jsxUrl.startsWith(new URL("./node_modules/", import.meta.url).href)) throw new Error("ambient SyTUI dependency");',
              'if (typeof root.TUI !== "function") throw new Error("missing TUI export");',
              'if (typeof component.Text !== "function") throw new Error("missing Text export");',
              'if (typeof root.SyTuiSettingsSurface !== "function") throw new Error("missing SyTUI surface export");',
              'if (typeof root.createSyPiSettingsSurface !== "function") throw new Error("missing SyTUI factory export");',
              'if (typeof root.SyTuiSettingsSurfaceError !== "function") throw new Error("missing SyTUI error export");',
              'const theme = { label: (text) => text, value: (text) => text, description: (text) => text, cursor: "> ", hint: (text) => text };',
              'const items = [{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }];',
              "const settings = { items, maxVisible: 1, theme, onChange: () => {}, onCancel: () => {}, reload: () => ({ items }) };",
              "const surface = root.createSyPiSettingsSurface({ useSyTui: true, legacy: { render: () => [], invalidate: () => {} }, settings });",
              'if (!(surface instanceof root.SyTuiSettingsSurface)) throw new Error("SyTUI factory did not create public surface");',
              'if (!surface.render(20).some((line) => line.includes("Theme"))) throw new Error("SyTUI public surface did not render");',
              'process.stdout.write("exports-ok\\n");',
            ].join("\n"),
          ],
          { cwd: installRoot, encoding: "utf8", env: npmEnv },
        );
        if (imported.status !== 0) {
          throw commandError("import smoke", imported.stderr, imported.stdout);
        }
        assert.strictEqual(imported.stdout, "exports-ok\n");
        assert.strictEqual(imported.stderr, "");
        assert.ok(!imported.stdout.includes(`${String.fromCharCode(27)}[`));
      } finally {
        rmSync(workspace, { recursive: true, force: true });
      }
    },
  );
});
