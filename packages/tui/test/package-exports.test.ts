import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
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

function copyPackageMetadata(stage: string): void {
  for (const name of ["package.json", "README.md", "LICENSE", "THIRD-PARTY-NOTICES"]) {
    cpSync(join(PACKAGE_ROOT, name), join(stage, name));
  }
}

function buildRuntimeDependencies(nodeModules: string): void {
  mkdirSync(join(nodeModules, "@sytui"), { recursive: true });
  const jsxSource = join(REPOSITORY_ROOT, "packages", "sytui-jsx");
  const jsxTarget = join(nodeModules, "@sytui", "jsx");
  mkdirSync(jsxTarget, { recursive: true });
  cpSync(join(jsxSource, "package.json"), join(jsxTarget, "package.json"));
  const jsxBuild = spawnSync(
    TSGO,
    [
      "-p",
      join(jsxSource, "tsconfig.build.json"),
      "--outDir",
      join(jsxTarget, "dist"),
      "--declarationMap",
      "false",
      "--sourceMap",
      "false",
      "--pretty",
      "false",
    ],
    { encoding: "utf8" },
  );
  if (jsxBuild.status !== 0) {
    throw commandError("hermetic SyTUI JSX build", jsxBuild.stderr, jsxBuild.stdout);
  }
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
        const stage = join(workspace, "stage");
        const artifacts = join(workspace, "artifacts");
        const installRoot = join(workspace, "install");
        const packageParent = join(installRoot, "node_modules", "@synthryn");
        mkdirSync(stage, { recursive: true });
        mkdirSync(artifacts, { recursive: true });
        mkdirSync(packageParent, { recursive: true });

        const build = spawnSync(
          TSGO,
          [
            "-p",
            join(PACKAGE_ROOT, "tsconfig.build.json"),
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
        if (build.status !== 0) throw commandError("build", build.stderr, build.stdout);
        copyPackageMetadata(stage);

        const npmEnv = { ...process.env, NO_COLOR: "1" };
        Reflect.deleteProperty(npmEnv, "FORCE_COLOR");
        const packed = spawnSync(
          NPM,
          [
            "pack",
            "--json",
            "--ignore-scripts",
            "--offline",
            "--cache",
            join(workspace, "npm-cache"),
            "--pack-destination",
            artifacts,
          ],
          { cwd: stage, encoding: "utf8", env: npmEnv },
        );
        if (packed.status !== 0) throw commandError("npm pack", packed.stderr, packed.stdout);
        const tarball = join(artifacts, packFilename(packed.stdout));

        const extracted = join(workspace, "extracted");
        mkdirSync(extracted, { recursive: true });
        const unpacked = spawnSync(TAR, ["-xzf", tarball, "-C", extracted], {
          encoding: "utf8",
        });
        if (unpacked.status !== 0) throw commandError("tar", unpacked.stderr, unpacked.stdout);

        renameSync(join(extracted, "package"), join(packageParent, "sypi-tui"));
        buildRuntimeDependencies(join(installRoot, "node_modules"));
        const packedMetadata: unknown = JSON.parse(
          readFileSync(join(packageParent, "sypi-tui", "package.json"), "utf8"),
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
