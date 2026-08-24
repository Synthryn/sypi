#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertPackedExportTargets,
  publicExportSubpaths,
} from "../../../scripts/sytui/pack-smoke-support.mjs";
import {
  addPackedExternalPackage,
  assertInstalledRuntimeGraph,
  launchLocalRegistry,
  startLocalRegistry,
  tarballDigests,
} from "../../../scripts/sytui/pack-registry.mjs";

const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const PACKAGES_ROOT = resolve(PACKAGE_ROOT, "..");
const REPOSITORY_ROOT = resolve(PACKAGES_ROOT, "..");
const TYPESCRIPT_CLI = resolve(REPOSITORY_ROOT, "node_modules/typescript/bin/tsc");
const LEGAL_ASSETS = Object.freeze([
  Object.freeze({
    path: "LICENSE",
    canonicalPath: join(REPOSITORY_ROOT, "LICENSE"),
  }),
  Object.freeze({
    path: "THIRD-PARTY-NOTICES",
    canonicalPath: join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES"),
  }),
]);
const DOCUMENTATION_ASSETS = Object.freeze([
  "docs/api.md",
  "docs/migration-guide.md",
  "docs/quickstart.md",
  "STABILITY.md",
]);

function readManifest(directory) {
  const path = join(directory, "package.json");
  if (!existsSync(path)) {
    throw new Error(`missing package manifest: ${relative(REPOSITORY_ROOT, path)}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`invalid package manifest: ${relative(REPOSITORY_ROOT, path)}`, {
      cause: error,
    });
  }
  if (typeof manifest.name !== "string") {
    throw new Error(`package manifest has no name: ${relative(REPOSITORY_ROOT, path)}`);
  }
  return Object.freeze({ directory, manifest });
}

function packageEntries() {
  return new Map(
    readdirSync(PACKAGES_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^sytui(?:-|$)/u.test(entry.name))
      .map((entry) => {
        const packageEntry = readManifest(join(PACKAGES_ROOT, entry.name));
        return [packageEntry.manifest.name, packageEntry];
      }),
  );
}

function packageClosure(target, entries) {
  const order = [];
  const visited = new Set();
  const visiting = new Set();

  function visit(name) {
    if (visited.has(name)) return;
    const entry = entries.get(name);
    if (entry === undefined) {
      throw new Error(`${target.manifest.name} has no local package: ${name}`);
    }
    if (visiting.has(name)) throw new Error(`cyclic local package dependency at ${name}`);
    visiting.add(name);
    for (const dependency of Object.keys(entry.manifest.dependencies ?? {})) {
      if (entries.has(dependency)) visit(dependency);
    }
    visiting.delete(name);
    visited.add(name);
    order.push(name);
  }

  visit(target.manifest.name);
  return order;
}

function runCommand(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
    windowsHide: true,
  });
  if (result.error !== undefined) {
    throw new Error(`${options.label} failed: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    const output = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n");
    throw new Error(
      `${options.label} failed with code ${String(result.status)}${output ? `\n${output}` : ""}`,
    );
  }
  return result.stdout;
}

function buildPackage(entry, environment) {
  runCommand(NPM_COMMAND, ["run", "build", "--silent"], {
    cwd: entry.directory,
    env: environment,
    label: `building ${entry.manifest.name}`,
  });
}

function packedMetadata(tarball, name, environment) {
  const output = runCommand(TAR_COMMAND, ["-xOf", tarball, "package/package.json"], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    label: `reading packed metadata for ${name}`,
  });
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`packed ${name} metadata is not valid JSON`, { cause: error });
  }
}

function assertLegalAssets(entry) {
  const declaredFiles = entry.manifest.files;
  if (!Array.isArray(declaredFiles)) {
    throw new Error(`${entry.manifest.name} must declare a files allowlist`);
  }
  for (const asset of LEGAL_ASSETS) {
    if (!declaredFiles.includes(asset.path)) {
      throw new Error(`${entry.manifest.name} files allowlist omits ${asset.path}`);
    }
    const packagePath = join(entry.directory, asset.path);
    if (!existsSync(packagePath)) {
      throw new Error(`${entry.manifest.name} is missing ${asset.path}`);
    }
    const packageBytes = readFileSync(packagePath);
    const canonicalBytes = readFileSync(asset.canonicalPath);
    if (!packageBytes.equals(canonicalBytes)) {
      throw new Error(`${entry.manifest.name} ${asset.path} differs from canonical attribution`);
    }
  }
}

function assertPackedArchive(name, sourceManifest, tarball, environment) {
  const archive = runCommand(TAR_COMMAND, ["-tf", tarball], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    label: `listing packed ${name}`,
  });
  const files = new Set(archive.split(/\r?\n/u).filter(Boolean));
  for (const required of [
    "package/package.json",
    "package/README.md",
    "package/dist/index.js",
    "package/dist/index.d.ts",
    ...LEGAL_ASSETS.map((asset) => `package/${asset.path}`),
  ]) {
    if (!files.has(required)) throw new Error(`packed ${name} is missing ${required}`);
  }
  if (DOCUMENTATION_ASSETS.some((documentation) => sourceManifest.files.includes(documentation))) {
    for (const documentation of DOCUMENTATION_ASSETS) {
      if (!files.has(`package/${documentation}`)) {
        throw new Error(`packed ${name} is missing documentation ${documentation}`);
      }
    }
  }
  if ([...files].some((file) => /(?:^|\/)src(?:\/|$)/u.test(file))) {
    throw new Error(`packed ${name} includes source files`);
  }
  const manifest = packedMetadata(tarball, name, environment);
  for (const field of [
    "name",
    "version",
    "private",
    "license",
    "type",
    "main",
    "types",
    "exports",
    "dependencies",
    "peerDependencies",
    "files",
    "engines",
  ]) {
    if (JSON.stringify(manifest[field]) !== JSON.stringify(sourceManifest[field])) {
      throw new Error(`packed ${name} changed its ${field} metadata`);
    }
  }
  assertPackedExportTargets(name, manifest, files);
  for (const asset of LEGAL_ASSETS) {
    const packed = runCommand(TAR_COMMAND, ["-xOf", tarball, `package/${asset.path}`], {
      cwd: REPOSITORY_ROOT,
      env: environment,
      label: `reading packed ${asset.path} for ${name}`,
    });
    const canonical = readFileSync(asset.canonicalPath, "utf8");
    if (packed !== canonical) {
      throw new Error(`packed ${name} ${asset.path} differs from canonical attribution`);
    }
  }
}

function packPackage(entry, destination, environment, validateLegalAssets = true) {
  if (validateLegalAssets) assertLegalAssets(entry);
  let records;
  try {
    records = JSON.parse(
      runCommand(
        NPM_COMMAND,
        [
          "pack",
          "--ignore-scripts",
          "--pack-destination",
          destination,
          "--json",
          "--loglevel=error",
        ],
        { cwd: entry.directory, env: environment, label: `packing ${entry.manifest.name}` },
      ),
    );
  } catch (error) {
    throw new Error(`packing ${entry.manifest.name} returned invalid npm metadata`, {
      cause: error,
    });
  }
  const filename = records[0]?.filename;
  if (typeof filename !== "string") {
    throw new Error(`packing ${entry.manifest.name} returned no tarball`);
  }
  const tarball = join(destination, filename);
  if (!existsSync(tarball)) {
    throw new Error(`packing ${entry.manifest.name} did not create ${filename}`);
  }
  const digest = tarballDigests(tarball);
  const record = records[0];
  if (record?.shasum !== digest.sha1 || record?.integrity !== digest.integrity) {
    throw new Error(
      `packing ${entry.manifest.name} returned digests that do not match its tarball bytes`,
    );
  }
  if (validateLegalAssets) {
    assertPackedArchive(entry.manifest.name, entry.manifest, tarball, environment);
  }
  return tarball;
}

function publicImportEntries(name, manifest) {
  return publicExportSubpaths(manifest.exports).map((subpath) => ({
    kind: subpath === "./package.json" ? "json" : "module",
    specifier: subpath === "." ? name : `${name}/${subpath.slice(2)}`,
  }));
}

function takeoverContractCheckFor(target) {
  if (target.manifest.name !== "sytui") return "";
  return [
    "const takeoverFacade = await import(packageNames[0]);",
    'const takeoverUi = await import([packageNames[0], "ui"].join("/"));',
    "for (const [surface, module, names] of [",
    '  ["startup", takeoverFacade, ["createApp", "runApp"]],',
    '  ["model", takeoverFacade, ["createAppSource"]],',
    '  ["transcript", takeoverUi, ["Transcript", "Markdown", "AgentStream"]],',
    '  ["tools", takeoverUi, ["StructuredToolParts"]],',
    '  ["approvals", takeoverUi, ["ApprovalQueue", "ApprovalQueueController"]],',
    '  ["questions", takeoverUi, ["QuestionQueue", "QuestionQueueController"]],',
    '  ["notifications", takeoverUi, ["Toast", "ToastStack", "StatusState"]],',
    '  ["editor", takeoverUi, ["Editor", "DocumentEditor", "Input", "Composer"]],',
    '  ["failure", takeoverFacade, ["SytuiAppError"]],',
    '  ["images", takeoverUi, ["Image", "Media"]],',
    "]) {",
    "  for (const name of names) {",
    '    assert.equal(typeof module[name], "function", surface + ": missing packed export " + name);',
    "  }",
    "}",
    "const takeoverRoot = takeoverFacade.createSytuiRenderRoot({",
    "  defaultViewport: { columns: 80, rows: 24 },",
    "});",
    "const takeoverScreen = takeoverUi.Panel({",
    '  label: "sypi takeover",',
    "  children: [",
    '    takeoverUi.Text({ text: "packed consumer" }),',
    "    takeoverUi.Transcript({ entries: [] }),",
    "    takeoverUi.AgentStream({ entries: [] }),",
    "    takeoverUi.StructuredToolParts({ parts: [] }),",
    "    takeoverUi.ApprovalQueue({ requests: [] }),",
    "    takeoverUi.QuestionQueue({ pending: [], columns: 20 }),",
    "    takeoverUi.Image({",
    '      alt: "preview",',
    "      bounds: { columns: 8, rows: 3 },",
    '      source: { mimeType: "image/png", data: "AAAA" },',
    "      capabilities: { images: false },",
    "    }),",
    "  ],",
    "});",
    "const takeoverRendered = takeoverRoot(takeoverScreen, {",
    "  events: [],",
    "  interaction: {",
    "    focusedNodeId: null,",
    "    terminalFocused: true,",
    "    viewport: { columns: 80, rows: 24 },",
    "  },",
    "  previousFrame: null,",
    '  reason: "initial",',
    "});",
    "assert.equal(takeoverRendered.frame.columns, 80);",
    "assert.equal(takeoverRendered.frame.rows, 24);",
    'assert.ok(takeoverRendered.frame.spans.length > 0, "packed takeover screen rendered no spans");',
  ].join("\n");
}

function packedTypeExample(name) {
  if (name === "sytui") {
    return `
import {
  createApp,
  createAppSource,
  createControllerSource,
  createThemeProvider,
  defineTheme,
  glyph,
  token,
  type SytuiActionHandlers,
  type UIActionContext,
} from "sytui";
import { createActionBinding, ListController, Text } from "sytui/ui";
import { generateSytuiStarter } from "sytui/starter";

const theme = defineTheme({
  id: "packed-example",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: { accent: "cyan" },
  glyphs: { marker: glyph("◆", "+") },
});
const provider = createThemeProvider(theme);
const accent = provider.token("accent");
const marker = provider.glyph("marker");
const semanticAccent = token("accent");
const list = new ListController({ items: [{ id: "ready", label: "ready" }] });
const source = createControllerSource({
  source: createAppSource({
    initialState: 0,
    render: (count) => Text({ text: String(count) + " " + accent + " " + marker + " " + semanticAccent }),
  }),
  controllers: { list },
});
const binding = createActionBinding({ commandId: "list.activate", title: "activate list item" });
const actions: SytuiActionHandlers = {
  "list.activate": (context: UIActionContext): void => {
    void context;
  },
};
const app = createApp({ source, actions, theme });
const starter = generateSytuiStarter;
void app;
void binding;
void starter;
`;
  }
  if (name === "@sytui/controllers") {
    return `
import {
  ControllerSet,
  ListController,
  TextInputController,
} from "@sytui/controllers";

const list = new ListController({ items: [{ id: "ready", label: "ready" }] });
const set = new ControllerSet({ list });
const input = new TextInputController({ maxLength: 64 });
void set;
void input;
`;
  }
  if (name === "@sytui/testing") {
    return `
import { captureFrameText, testRender } from ${JSON.stringify("@sytui/testing")};
import { Text } from "@sytui/ui";

const renderer = testRender(Text({ text: "ready" }));
const frameText = captureFrameText(renderer.output.frame);
const keyboard = renderer.user.keyboard("Enter");
renderer.dispose();
void frameText;
void keyboard;
`;
  }
  return "";
}

function writeConsumer(directory, tarballs, target) {
  const directNames = [target.manifest.name];
  const dependencies = Object.fromEntries(
    directNames.map((name) => {
      const tarball = tarballs.get(name);
      if (tarball === undefined) throw new Error(`missing packed tarball for ${name}`);
      return [name, `file:${tarball}`];
    }),
  );
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "sytui-clean-consumer",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies,
        ...(target.manifest.name === "@sytui/react"
          ? { devDependencies: { "@types/react": "19.2.18" } }
          : {}),
      },
      null,
      2,
    )}\n`,
  );
  const names = JSON.stringify([target.manifest.name]);
  const publicImports = JSON.stringify(publicImportEntries(target.manifest.name, target.manifest));
  const customThemeCheck =
    target.manifest.name === "sytui"
      ? `
const facade = await import(packageNames[0]);
const { jsx, jsxs } = await import([packageNames[0], "jsx-runtime"].join("/"));
const theme = facade.defineTheme({
  id: "packed-facade-theme",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: { accent: "cyan" },
  glyphs: { marker: facade.glyph("◆", "+") },
});
const provider = facade.createThemeProvider(theme);
assert.equal(Object.isFrozen(theme), true);
assert.equal(provider.token("accent"), "accent");
assert.equal(provider.glyph("marker"), "marker");
const compiled = provider.compile({
  style: { paint: { foreground: provider.token("accent") } },
});
assert.equal(compiled.ok, true);
assert.equal(compiled.value.style.paint.foreground, "cyan");
const resolvedTheme = provider.resolve({ ascii: true });
assert.equal(resolvedTheme.ok, true);
assert.equal(resolvedTheme.value.glyphs.marker.ascii, "+");
const stateRoot = facade.createSytuiRenderRoot();
const stateContext = {
  events: [],
  interaction: { focusedNodeId: null, terminalFocused: true, viewport: { columns: 32, rows: 4 } },
  previousFrame: null,
  reason: "initial",
};
const initialStateElement = jsxs("view", {
  id: 10n,
  className: "bg-surface focus-within:bg-focus",
  children: [
    jsx("text", {
      id: 11n,
      className: "fg-text focus:fg-danger",
      text: "focused",
      style: { interaction: { focusable: true } },
    }),
    jsx("text", {
      id: 12n,
      className: "fg-text selected:fg-success active:fg-warning",
      semantics: { role: "button", state: { selected: true } },
      text: "selected",
    }),
    jsx("text", {
      id: 13n,
      className: "fg-text disabled:fg-muted",
      semantics: { role: "button", state: { disabled: true } },
      text: "disabled",
    }),
  ],
});
const initialStateFrame = stateRoot(initialStateElement, stateContext);
initialStateFrame.onCommit?.();
const nextStateElement = jsxs("view", {
  id: 10n,
  className: "bg-surface focus-within:bg-focus",
  children: [
    jsx("text", {
      id: 11n,
      className: "fg-text focus:fg-danger",
      text: "focused",
      style: { interaction: { focusable: true } },
    }),
    jsx("text", {
      id: 12n,
      className: "fg-text selected:fg-success active:fg-warning",
      text: "selected",
    }),
    jsx("text", { id: 13n, className: "fg-text disabled:fg-muted", text: "disabled" }),
  ],
});
const nextStateFrame = stateRoot(nextStateElement, {
  ...stateContext,
  interaction: { ...stateContext.interaction, focusedNodeId: 11n },
  events: [
    {
      command: null,
      event: {
        action: "press",
        button: "primary",
        column: 1,
        delta: 0,
        modifiers: [],
        row: 0,
        routeGeneration: "1",
        type: "mouse",
      },
      handled: true,
      keyboard: null,
      pointer: null,
      route: "pointer",
      targetId: 12n,
      terminalFocused: true,
      viewport: { columns: 32, rows: 4 },
    },
  ],
});
assert.ok(nextStateFrame.frame.styles.some((style) => style.foreground === "red"));
assert.ok(nextStateFrame.frame.styles.some((style) => style.background === "yellow"));
assert.ok(nextStateFrame.frame.styles.some((style) => style.foreground === "yellow"));
assert.ok(nextStateFrame.frame.styles.some((style) => style.foreground === "cyan"));
`
      : "";
  writeFileSync(
    join(directory, "verify.mjs"),
    `import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const packageNames = ${names};
const consumerRoot = realpathSync(dirname(fileURLToPath(import.meta.url)));
const nodeModulesRoot = realpathSync(join(consumerRoot, "node_modules"));
const nodeModulesUrl = new URL("node_modules/", import.meta.url).href;
const publicImports = ${publicImports};
for (const packageName of packageNames) {
  const module = await import(packageName);
  assert.ok(Object.keys(module).length > 0, \`empty public root: \${packageName}\`);
  const resolved = await import.meta.resolve(packageName);
  assert.ok(resolved.startsWith(nodeModulesUrl), \`workspace resolution for \${packageName}: \${resolved}\`);
  const physicalPath = realpathSync(fileURLToPath(resolved));
  assert.ok(
    physicalPath.startsWith(nodeModulesRoot + sep),
    \`workspace resolution for \${packageName}: \${physicalPath}\`,
  );
  for (const privatePath of ["src/index.js", "dist/index.js", "private"]) {
    await assert.rejects(
      import(packageName + "/" + privatePath),
      (error) => error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED",
    );
  }
}
for (const { kind, specifier } of publicImports) {
  const resolved = await import.meta.resolve(specifier);
  if (kind === "module") {
    const module = await import(specifier);
    assert.ok(Object.keys(module).length > 0, \`empty public export: \${specifier}\`);
  }
  assert.ok(resolved.includes("/node_modules/"), \`workspace resolution for \${specifier}: \${resolved}\`);
}
${customThemeCheck}
${takeoverContractCheckFor(target)}
process.stdout.write(\`sytui-pack: \${packageNames.length} clean consumer roots verified\\n\`);
`,
  );
  const moduleImports = publicImportEntries(target.manifest.name, target.manifest).filter(
    ({ kind }) => kind === "module",
  );
  const typeImports = moduleImports.map(
    ({ specifier }, index) =>
      `import type * as PublicExport${String(index)} from ${JSON.stringify(specifier)};`,
  );
  const typeSurface = moduleImports.map((_, index) => `typeof PublicExport${String(index)}`);
  const typeExample = packedTypeExample(target.manifest.name);
  writeFileSync(
    join(directory, "verify.ts"),
    `${typeImports.join("\n")}\n\ntype PackedPublicSurface = [${typeSurface.join(", ")}];\nexport type { PackedPublicSurface };\n${typeExample}`,
  );
  writeFileSync(
    join(directory, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          exactOptionalPropertyTypes: true,
          forceConsistentCasingInFileNames: true,
          lib: ["ES2024", "DOM", "DOM.Iterable"],
          module: "NodeNext",
          moduleResolution: "NodeNext",
          noEmit: true,
          noImplicitOverride: true,
          noUncheckedIndexedAccess: true,
          strict: true,
          target: "ES2024",
          types: [],
        },
        include: ["verify.ts"],
      },
      null,
      2,
    )}\n`,
  );
}

function runTypeConsumer(directory, environment, name) {
  if (!existsSync(TYPESCRIPT_CLI)) throw new Error(`missing TypeScript compiler for ${name}`);
  runCommand(
    process.execPath,
    [TYPESCRIPT_CLI, "--project", "tsconfig.json", "--pretty", "false"],
    { cwd: directory, env: environment, label: `typechecking ${name} consumer` },
  );
}

function resolveTargetDirectory(packageDirectory) {
  const requested = packageDirectory ?? process.env.npm_package_json ?? process.cwd();
  const resolved = resolve(requested);
  return basename(resolved) === "package.json" ? dirname(resolved) : resolved;
}

export function runPackCheck(packageDirectory) {
  const targetDirectory = resolveTargetDirectory(packageDirectory);
  const entries = packageEntries();
  const target = [...entries.values()].find(
    (entry) => resolve(entry.directory) === targetDirectory,
  );
  if (target === undefined) throw new Error(`not an R1 SyTUI package: ${targetDirectory}`);
  const buildOrder = packageClosure(target, entries);
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-"));
  const cacheDirectory = join(temporaryDirectory, "npm-cache");
  const packsDirectory = join(temporaryDirectory, "packs");
  const consumerDirectory = join(temporaryDirectory, "consumer");
  mkdirSync(cacheDirectory, { recursive: true });
  mkdirSync(packsDirectory, { recursive: true });
  mkdirSync(consumerDirectory, { recursive: true });
  const environment = {
    ...process.env,
    npm_config_audit: "false",
    npm_config_cache: cacheDirectory,
    npm_config_fund: "false",
    npm_config_loglevel: "error",
    npm_config_offline: "true",
    npm_config_progress: "false",
    npm_config_update_notifier: "false",
  };
  const tarballs = new Map();
  const packedManifests = new Map();
  let registryServer;
  try {
    for (const name of buildOrder) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      buildPackage(entry, environment);
    }
    for (const name of buildOrder) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      const tarball = packPackage(entry, packsDirectory, environment);
      tarballs.set(name, tarball);
      packedManifests.set(name, packedMetadata(tarball, name, environment));
    }
    const registry = startLocalRegistry(temporaryDirectory, tarballs, entries);
    for (const [name, directory] of registry.externalPacks) {
      const externalEntry = readManifest(directory);
      const tarball = packPackage(externalEntry, packsDirectory, environment, false);
      addPackedExternalPackage(registry, name, tarball, externalEntry.manifest);
    }
    registryServer = launchLocalRegistry(registry);
    const installEnvironment = {
      ...environment,
      npm_config_offline: "false",
      npm_config_registry: registryServer.url,
    };
    writeConsumer(consumerDirectory, tarballs, target);
    runCommand(
      NPM_COMMAND,
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-package-lock",
        `--registry=${registryServer.url}`,
        "--loglevel=error",
      ],
      {
        cwd: consumerDirectory,
        env: installEnvironment,
        label: `installing ${target.manifest.name} consumer`,
      },
    );
    assertInstalledRuntimeGraph(
      consumerDirectory,
      target.manifest.name,
      buildOrder,
      packedManifests,
    );
    const output = runCommand(process.execPath, ["verify.mjs"], {
      cwd: consumerDirectory,
      env: installEnvironment,
      label: `running ${target.manifest.name} consumer`,
    });
    process.stdout.write(output);
    runTypeConsumer(consumerDirectory, installEnvironment, target.manifest.name);
  } finally {
    registryServer?.stop();
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    runPackCheck(process.argv[2]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-pack: ${message}\n`);
    process.exitCode = 1;
  }
}
