import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ExtensionContext,
  type RequirementDisclosure,
  type ToolInfo,
  initTheme,
} from "@synthryn/sypi-coding-agent";

import { mountBoard, readSeedCatalog } from "@synthryn/sypi-coding-agent/extension-api";
import {
  type Component,
  type RenderContext,
  type RenderedRegion,
  getKeybindings,
  KeybindingsManager,
  setKeybindings,
  TUI_KEYBINDINGS,
  visibleWidth,
} from "@synthryn/sypi-tui";

import { beforeAll, describe, expect, it } from "vitest";
import {
  createHarness,
  type Harness,
  readTestProfile,
  testStatePath,
  type TestToggleGate,
  writeTestProfile,
} from "../../../../test/harness.ts";
import {
  checkoutSourceForEntry,
  declarationRefusal,
  deriveEntryTags,
  editInstallList,
  entrySource,
  gitSourceForEntry,
  gateNamesFor,
  installedManifest,
  isInstalled,
  isRemoteSource,
  installSourceForEntry,
  looksLikeSource,
  readIndex,
  readInstallList,
  recordChoice,
  resolveGitSourceForCwd,
  seedIndex,
  synthesizeEntry,
  undoInstallListAdd,
  type IndexEntry,
} from "./catalog.ts";
import { sourceRoutesForEntries } from "./source-routes.ts";
import { registerExt, requirementDisclosure } from "./index.ts";
import { requirementsText } from "./picker-support.ts";
import {
  ExtensionPicker,
  measureTokenFacts,
  toolWireTokens,
  type Fg,
  type LoadPickerCatalog,
  type PerformInstall,
  type PerformRemove,
  type PickerResult,
  type PickerRow,
  type TokenFact,
} from "./picker.ts";

interface RegisteredExtensionSettingsRoute {
  readonly content: (
    ctx: ExtensionContext,
    host: {
      readonly foreground: Fg;
      requestRender(): void;
      close(): void;
    },
  ) => ExtensionPicker;
  open(ctx: ExtensionContext): Promise<void>;
}

function extensionSettingsRoute(h: Harness): RegisteredExtensionSettingsRoute {
  const route = h.settingsRoutes.get("extension-ext-catalog") as
    | RegisteredExtensionSettingsRoute
    | undefined;
  if (route === undefined) throw new Error("extension settings route not registered");
  return route;
}

/**
 * Run the hidden compatibility command with a scripted command ctx: `reload` stubbed and counted.
 * `materialize` replaces the default fetch stub, so a failing fetch can be
 * scripted without a network.
 */
async function runExt(
  h: Harness,
  args: string,
  materialize?: (receipt: RequirementDisclosure) => Promise<void>,
  options: { readonly activeTurn?: boolean } = {},
): Promise<{
  materializations: RequirementDisclosure[];
  reloads: number;
  waitForIdleCalls: number;
}> {
  const command = h.commands.get("ext");
  if (command === undefined) throw new Error("ext command not registered");
  let reloads = 0;
  let waitForIdleCalls = 0;
  const materializations: RequirementDisclosure[] = [];
  const base = h.ctx as unknown as Record<string, unknown>;
  const ctx = {
    ...base,
    isIdle: (): boolean => options.activeTurn !== true,
    waitForIdle: async (): Promise<void> => {
      waitForIdleCalls += 1;
    },
    reload: (): Promise<void> => {
      reloads += 1;
      return Promise.resolve();
    },
    materializeOptionalPackage: async (receipt: RequirementDisclosure): Promise<void> => {
      materializations.push(receipt);
      if (materialize !== undefined) return materialize(receipt);
      editInstallList(receipt.request.source, true);
    },
  } as unknown as ExtensionContext;
  await command.handler(args, ctx);
  return { materializations, reloads, waitForIdleCalls };
}

/**
 * Run the Settings > extensions route with the board mounted for real: `ui.runBoard` invokes
 * the factory instead of resolving a queued receipt, so the picker's own
 * install and remove seams run and `drive` can script the keys the user
 * would press.
 */
async function runExtBoard(
  h: Harness,
  drive: (component: Component) => void | Promise<void>,
  materialize: (receipt: RequirementDisclosure) => Promise<void>,
): Promise<{ reloads: number }> {
  const route = extensionSettingsRoute(h);
  let reloads = 0;
  const base = h.ctx as unknown as Record<string, unknown>;
  const ui = base["ui"] as Record<string, unknown>;
  const ctx = {
    ...base,
    ui: {
      ...ui,
      runBoard: ({
        factory,
      }: {
        readonly factory: (
          tui: { requestRender(): void },
          theme: { fg: typeof identity; bg: typeof identity; bold(text: string): string },
          keybindings: KeybindingsManager,
          done: (result: PickerResult | undefined) => void,
        ) => Component;
      }): Promise<unknown> =>
        new Promise((resolve, reject) => {
          void Promise.resolve(
            factory(
              { requestRender: (): void => {} },
              { fg: identity, bg: identity, bold: (text) => text },
              new KeybindingsManager(TUI_KEYBINDINGS),
              (result) => resolve({ route: "overlay", value: result }),
            ),
          )
            .then(drive)
            .catch(reject);
        }),
    },
    reload: (): Promise<void> => {
      reloads += 1;
      return Promise.resolve();
    },
    materializeOptionalPackage: (receipt: RequirementDisclosure): Promise<void> =>
      materialize(receipt),
  } as unknown as ExtensionContext;
  await route.open(ctx);
  return { reloads };
}

async function runExtSettings(h: Harness): Promise<{ reloads: number }> {
  const route = extensionSettingsRoute(h);
  let reloads = 0;
  const base = h.ctx as unknown as Record<string, unknown>;
  const ctx = {
    ...base,
    reload: (): Promise<void> => {
      reloads += 1;
      return Promise.resolve();
    },
  } as unknown as ExtensionContext;
  await route.open(ctx);
  return { reloads };
}

function installedSources(): string[] {
  const list = readInstallList();
  return list === undefined ? [] : [...list.sources];
}

function writeRemoteIndex(): void {
  const indexDir = testStatePath("ext");
  mkdirSync(indexDir, { recursive: true });
  writeFileSync(
    join(indexDir, "index.json"),
    JSON.stringify({
      version: 2,
      extensions: [
        {
          name: "extra",
          extension: "sypi-extra",
          summary: "a packaged optional extension",
          extensionApi: ">=0.5 <0.6",
          source: { kind: "remote", spec: "npm:sypi-extra@0.2.0" },
          requirements: [],
          homepage:
            "https://github.com/Synthryn/sypi/tree/main/packages/extensions/optional/sypi-extra",
          repository: "https://github.com/Synthryn/sypi",
          author: "A. Third Party",
        },
      ],
    }),
  );
}

function writeLocalExtension(root: string, name: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name, sypi: { extensionApi: ">=0.1", extensions: ["index.ts"] } }),
  );
  return dir;
}

const OFFICIAL_NAMES = [
  "swagger",
  "verify",
  "survey",
  "plumber",
  "notify",
  "atlassian",
  "ast-edit",
  "checkpoint",
  "hashline",
  "code-intel",
  "context",
  "budget",
  "compaction",
  "codegraph",
  "goal",
  "loopguard",
  "lazygit",
  "cd",
  "scope",
  "redact",
  "osc",
  "scratch",
  "slashguard",
  "playbook",
  "slop",
  "tasks",
  "plan",
  "digest",
  "drift",
  "discovery",
  "tracker",
  "openrouter",
  "netpeek",
  "refine",
  "caffeinate",
  "scheduler",
  "view",
  "ask",
  "doctor",
  "editor",
  "mcp",
  "memory",
  "permissions",
  "report",
  "rtk",
  "sandbox",
  "sessions",
  "skills",
  "subagents",
  "theme",
  "web",
  "remote",
];

const ORIGIN_DEV_CATALOG_FIXTURE = join(
  import.meta.dirname,
  "test-fixtures",
  "catalog-origin-dev.json",
);

describe("sypi-ext index", () => {
  it("offers npm and monorepo git sources for every shipped entry", () => {
    createHarness();
    const index = readIndex(process.cwd());
    for (const entry of index.extensions) {
      expect(installSourceForEntry(entry, "npm")).toMatch(/^npm:/u);
      expect(gitSourceForEntry(entry), entry.name).toMatch(/^git:[^#]+#[^#]+/u);
    }
  });

  it("uses the current SyPi checkout branch for its Git source", () => {
    const h = createHarness();
    execFileSync("git", ["init", "--initial-branch=feature/lazygit"], {
      cwd: h.cwd,
      stdio: "ignore",
    });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/Synthryn/sypi"], {
      cwd: h.cwd,
      stdio: "ignore",
    });

    const entry = pickerEntry();
    expect(gitSourceForEntry(entry, h.cwd)).toBe(
      "git:github.com/Synthryn/sypi@feature/lazygit#packages/extensions/optional/sypi-sample",
    );
    expect(
      resolveGitSourceForCwd(
        "git:github.com/Synthryn/sypi@main#packages/extensions/optional/sypi-sample",
        h.cwd,
      ),
    ).toBe("git:github.com/Synthryn/sypi@feature/lazygit#packages/extensions/optional/sypi-sample");
  });

  it("uses the local package for a checkout install", () => {
    const h = createHarness();
    execFileSync("git", ["init", "--initial-branch=feature/lazygit"], {
      cwd: h.cwd,
      stdio: "ignore",
    });
    writeFileSync(join(h.cwd, "package.json"), JSON.stringify({ name: "sypi" }));
    mkdirSync(join(h.cwd, "packages/coding-agent"), { recursive: true });
    mkdirSync(join(h.cwd, "packages/extensions"), { recursive: true });
    const packagePath = join(h.cwd, "packages/extensions/optional/sypi-sample");
    mkdirSync(packagePath, { recursive: true });
    const packageDir = realpathSync(packagePath);
    writeFileSync(
      join(packageDir, "package.json"),
      JSON.stringify({
        name: "@synthryn/sypi-sample",
        sypi: { extensionApi: ">=0.5 <0.6", extensions: ["index.js"] },
      }),
    );

    const entry = pickerEntry();
    expect(checkoutSourceForEntry(entry, h.cwd)).toBe(packageDir);
    expect(installSourceForEntry(entry, "git", h.cwd)).toBe(packageDir);
  });

  it("resolves a catalog batch from one checkout snapshot", () => {
    const h = createHarness();
    execFileSync("git", ["init", "--initial-branch=feature/lazygit"], {
      cwd: h.cwd,
      stdio: "ignore",
    });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/Synthryn/sypi"], {
      cwd: h.cwd,
      stdio: "ignore",
    });
    writeFileSync(join(h.cwd, "package.json"), JSON.stringify({ name: "sypi" }));
    mkdirSync(join(h.cwd, "packages/coding-agent"), { recursive: true });
    const packagePath = join(h.cwd, "packages/extensions/optional/sypi-sample");
    mkdirSync(packagePath, { recursive: true });
    writeFileSync(join(packagePath, "package.json"), JSON.stringify({ name: "sypi-sample" }));

    expect(sourceRoutesForEntries([pickerEntry(), pickerEntry()], h.cwd)).toEqual([
      {
        localSource: realpathSync(packagePath),
        gitSource:
          "git:github.com/Synthryn/sypi@feature/lazygit#packages/extensions/optional/sypi-sample",
      },
      {
        localSource: realpathSync(packagePath),
        gitSource:
          "git:github.com/Synthryn/sypi@feature/lazygit#packages/extensions/optional/sypi-sample",
      },
    ]);
  });

  it("uses master for the SyPi Git source outside a matching checkout", () => {
    createHarness();
    const entry = pickerEntry();
    expect(gitSourceForEntry(entry)).toBe(
      "git:github.com/Synthryn/sypi@master#packages/extensions/optional/sypi-sample",
    );
  });

  it("offers only declared versioned optional sources", () => {
    createHarness();
    const index = readIndex(process.cwd());
    expect(index.extensions).toHaveLength(OFFICIAL_NAMES.length);
    expect(index.extensions.map((entry) => entry.name)).not.toEqual(
      expect.arrayContaining(["ext", "google-oauth", "stdin"]),
    );
    expect(index.extensions.find((entry) => entry.name === "notify")).toMatchObject({
      name: "notify",
      extension: "@synthryn/sypi-notify",
      extensionApi: ">=0.5 <0.6",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-notify@0.5.0",
      },
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "system-tool", name: "terminal-notifier or osascript on macOS" },
        { kind: "system-tool", name: "notify-send on Linux" },
        { kind: "system-tool", name: "PowerShell on Windows" },
      ],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "hashline")).toMatchObject({
      name: "hashline",
      extension: "@synthryn/sypi-hashline",
      extensionApi: ">=0.5 <0.6",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-hashline@0.5.0",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "code-intel")).toMatchObject({
      name: "code-intel",
      extension: "@synthryn/sypi-code-intel",
      extensionApi: ">=0.5 <0.6",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-code-intel@0.5.0",
      },
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "system-tool", name: "typescript-language-server on PATH for TS/JS" },
        { kind: "system-tool", name: "configured language server on PATH for other languages" },
      ],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "codegraph")).toMatchObject({
      name: "codegraph",
      extension: "@synthryn/sypi-codegraph",
      extensionApi: ">=0.5 <0.6",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-codegraph@0.5.0",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "digest")).toMatchObject({
      name: "digest",
      extension: "@synthryn/sypi-digest",
      extensionApi: ">=0.5 <0.6",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-digest@0.5.0",
      },
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "system-tool", name: "git on PATH" },
      ],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "slashguard")).toMatchObject({
      name: "slashguard",
      extension: "@synthryn/sypi-slashguard",
      extensionApi: ">=0.5 <0.6",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-slashguard@0.5.0",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "slop")).toMatchObject({
      name: "slop",
      extension: "@synthryn/sypi-slop",
      extensionApi: ">=0.5 <0.6",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-slop@0.5.0",
      },
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "system-tool", name: "git on PATH" },
      ],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "atlassian")).toMatchObject({
      name: "atlassian",
      extension: "@synthryn/sypi-atlassian",
      extensionApi: ">=0.5 <0.6",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-atlassian@0.5.0",
      },
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "external-account", name: "Atlassian account" },
      ],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "scheduler")).toMatchObject({
      name: "scheduler",
      extension: "@synthryn/sypi-scheduler",
      extensionApi: ">=0.5 <0.6",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-scheduler@0.5.0",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "caffeinate")).toMatchObject({
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "system-tool", name: "caffeinate on macOS" },
        { kind: "system-tool", name: "systemd-inhibit or caffeinate on Linux" },
        { kind: "system-tool", name: "PowerShell on Windows and WSL" },
      ],
    });
  });

  it("returns a declared remote source without resolving a local path", () => {
    expect(
      entrySource({
        name: "published",
        extension: "sypi-published",
        summary: "published optional",
        extensionApi: ">=0.1",
        author: "unknown",
        source: { kind: "remote", spec: "npm:sypi-published@0.2.0" },
        requirements: [],
      }),
    ).toBe("npm:sypi-published@0.2.0");
  });

  it("seeds no checkout-relative entry and leaves a user's edits alone", () => {
    createHarness();
    const target = testStatePath("ext", "index.json");
    seedIndex();
    expect(JSON.parse(readFileSync(target, "utf8"))).toMatchObject({
      version: 2,
      extensions: OFFICIAL_NAMES.map((name) => ({ name, official: true })),
    });
    writeFileSync(target, JSON.stringify({ version: 1, extensions: [] }));
    seedIndex();
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ version: 2, extensions: [] });
  });

  // The seed is read through the extension API's readSeedCatalog, which
  // resolves next to the product catalog module in every layout (source
  // checkout, bundled kit, dist) — never against a repo checkout path.
  it("seeds exactly the installable product catalog", () => {
    createHarness();
    seedIndex();
    const seeded: unknown = JSON.parse(readFileSync(testStatePath("ext", "index.json"), "utf8"));
    const seed = readSeedCatalog();
    expect(seeded).toEqual({
      version: 2,
      extensions: seed.extensions.filter(
        (entry) => !["mysql", "ext", "google-oauth", "stdin"].includes(entry.name),
      ),
    });
  });

  it("retires an unmodified origin/dev v2 seed after the API bump", () => {
    createHarness();
    const target = testStatePath("ext", "index.json");
    mkdirSync(testStatePath("ext"), { recursive: true });
    writeFileSync(target, readFileSync(ORIGIN_DEV_CATALOG_FIXTURE));
    const installable = readSeedCatalog().extensions.filter(
      (entry) => !["mysql", "ext", "google-oauth", "stdin"].includes(entry.name),
    );

    seedIndex();

    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({
      version: 2,
      extensions: installable,
    });
  });

  it("preserves a modified previous v2 catalog", () => {
    createHarness();
    const target = testStatePath("ext", "index.json");
    mkdirSync(testStatePath("ext"), { recursive: true });
    const fixture: unknown = JSON.parse(readFileSync(ORIGIN_DEV_CATALOG_FIXTURE, "utf8"));
    if (typeof fixture !== "object" || fixture === null)
      throw new Error("catalog fixture is invalid");
    const extensions = (fixture as { extensions?: unknown }).extensions;
    if (!Array.isArray(extensions) || extensions.length === 0) {
      throw new Error("catalog fixture has no entries");
    }
    const first = extensions[0];
    if (typeof first !== "object" || first === null) throw new Error("catalog entry is invalid");
    const modified = {
      ...(fixture as Record<string, unknown>),
      extensions: [{ ...first, summary: "user-maintained catalog entry" }, ...extensions.slice(1)],
    };
    writeFileSync(target, `${JSON.stringify(modified, null, 2)}\n`);

    seedIndex();

    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(modified);
  });

  it("lets the global copy win over the bundle", () => {
    const h = createHarness();
    mkdirSync(testStatePath("ext"), { recursive: true });
    writeFileSync(
      testStatePath("ext", "index.json"),
      JSON.stringify({
        version: 2,
        extensions: [
          {
            name: "local",
            extension: "sypi-local",
            summary: "an entry only the global copy knows",
            extensionApi: ">=0.1",
            source: { kind: "remote", spec: "git:example.invalid/user/repo" },
            requirements: [],
            author: "A. Third Party",
          },
        ],
      }),
    );
    expect(readIndex(h.cwd).extensions.map((e) => e.name)).toEqual(["local"]);
  });

  it("fails closed on a stale checkout-relative index", () => {
    const h = createHarness();
    const indexDir = testStatePath("ext");
    mkdirSync(indexDir, { recursive: true });
    writeFileSync(
      join(indexDir, "index.json"),
      JSON.stringify({
        version: 1,
        extensions: [
          {
            name: "mysql",
            extension: "sypi-mysql",
            summary: "legacy identity",
            extensionApi: ">=0.1",
            source: { kind: "bundled", path: "extensions/sypi-mysql" },
            requirements: [],
          },
          {
            name: "extra",
            extension: "sypi-extra",
            summary: "checkout-relative",
            extensionApi: ">=0.1",
            source: { kind: "bundled", path: "extensions/sypi-extra" },
            requirements: [],
          },
          {
            name: "published",
            extension: "sypi-published",
            summary: "installable",
            extensionApi: ">=0.1",
            source: { kind: "remote", spec: "npm:sypi-published@0.2.0" },
            requirements: [],
          },
        ],
      }),
    );
    expect(readIndex(h.cwd).extensions.map((entry) => entry.name)).toEqual(OFFICIAL_NAMES);
  });

  it("ignores a malformed layer rather than failing the session", () => {
    const h = createHarness();
    mkdirSync(testStatePath("ext"), { recursive: true });
    writeFileSync(testStatePath("ext", "index.json"), "{ not json");
    expect(readIndex(h.cwd).extensions.map((entry) => entry.name)).toEqual(OFFICIAL_NAMES);
  });

  it("rejects a legacy index entry without explicit requirements", () => {
    const h = createHarness();
    mkdirSync(testStatePath("ext"), { recursive: true });
    writeFileSync(
      testStatePath("ext", "index.json"),
      JSON.stringify({
        version: 1,
        extensions: [
          {
            name: "legacy",
            extension: "sypi-legacy",
            summary: "missing disclosure",
            extensionApi: ">=0.1",
            source: { kind: "remote", spec: "npm:sypi-legacy@0.2.0" },
          },
        ],
      }),
    );
    expect(readIndex(h.cwd).extensions.map((entry) => entry.name)).toEqual(OFFICIAL_NAMES);
  });

  it("rejects official records without immutable source, integrity, bounded api, or npm requirement", () => {
    const h = createHarness();
    const indexDir = testStatePath("ext");
    mkdirSync(indexDir, { recursive: true });
    const valid = {
      name: "official",
      extension: "@synthryn/official",
      summary: "official optional",
      extensionApi: ">=0.5 <0.6",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/official@0.1.0",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
      author: "Official Author",
    };
    const invalid = [
      { ...valid, source: { ...valid.source, spec: "npm:@synthryn/official@^0.1" } },
      { ...valid, source: { kind: "remote", spec: valid.source.spec } },
      { ...valid, extensionApi: ">=0.1" },
      { ...valid, requirements: [] },
    ];
    for (const entry of invalid) {
      writeFileSync(
        join(indexDir, "index.json"),
        JSON.stringify({ version: 2, extensions: [entry] }),
      );
      expect(readIndex(h.cwd).extensions.map((candidate) => candidate.name)).toEqual(
        OFFICIAL_NAMES,
      );
    }
  });

  it("accepts every supported requirement kind", () => {
    const h = createHarness();
    mkdirSync(testStatePath("ext"), { recursive: true });
    writeFileSync(
      testStatePath("ext", "index.json"),
      JSON.stringify({
        version: 2,
        extensions: [
          {
            name: "requirements",
            extension: "sypi-requirements",
            summary: "declared requirements",
            extensionApi: ">=0.1",
            source: { kind: "remote", spec: "npm:sypi-requirements@0.2.0" },
            requirements: [
              { kind: "external-account", name: "example account" },
              { kind: "api-key", name: "EXAMPLE_API_KEY" },
              { kind: "token", name: "access token" },
              { kind: "password", name: "database password" },
              { kind: "system-tool", name: "git" },
              { kind: "runtime", name: "node >=22" },
            ],
            author: "A. Third Party",
          },
        ],
      }),
    );
    expect(readIndex(h.cwd).extensions[0]?.requirements).toHaveLength(6);
  });
});

describe("sypi-ext source parsing", () => {
  it("separates fetched sources from on-disk ones", () => {
    expect(isRemoteSource("git:github.com/user/repo")).toBe(true);
    expect(isRemoteSource("npm:@scope/pkg@1.0.0")).toBe(true);
    expect(isRemoteSource("https://example.invalid/user/repo")).toBe(true);
    expect(isRemoteSource("/opt/thing")).toBe(false);
  });

  it("accepts a source spec or a path, and nothing else", () => {
    expect(looksLikeSource("git:github.com/user/repo")).toBe(true);
    expect(looksLikeSource("./local")).toBe(true);
    expect(looksLikeSource("/abs/local")).toBe(true);
    expect(looksLikeSource("mysql")).toBe(false);
  });

  it("discloses declared and unknown requirements before install", () => {
    expect(requirementDisclosure("npm:example@1", [])).toContain("none declared");
    expect(
      requirementDisclosure("npm:example@1", [{ kind: "api-key", name: "EXAMPLE_API_KEY" }]),
    ).toContain("api-key: EXAMPLE_API_KEY");
    expect(
      requirementDisclosure("npm:example@1", [{ kind: "runtime", name: "node >=22" }]),
    ).toContain("runtime: node >=22");
    expect(requirementDisclosure("./local", undefined)).toContain("requirements are unknown");
  });

  it("shows the unknown wording for requirements with no catalog metadata", () => {
    expect(requirementsText(undefined)).toBe("unknown - disclosed at install");
    expect(requirementsText([])).toBe("none declared");
  });
});

describe("sypi-ext install list", () => {
  it("adds and drops one source, leaving every other setting untouched", () => {
    createHarness();
    writeFileSync(
      testStatePath("settings.json"),
      JSON.stringify({ theme: "maple", packages: ["npm:keep-me"] }),
    );
    expect(editInstallList("/opt/thing", true)).toBe("added");
    expect(editInstallList("/opt/thing", true)).toBe("unchanged");
    expect(installedSources()).toEqual(["npm:keep-me", "/opt/thing"]);
    expect(editInstallList("/opt/thing", false)).toBe("removed");
    expect(editInstallList("/opt/thing", false)).toBe("unchanged");
    const settings = JSON.parse(readFileSync(testStatePath("settings.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(settings["theme"]).toBe("maple");
    expect(settings["packages"]).toEqual(["npm:keep-me"]);
  });

  it("refuses to touch an unreadable settings file", () => {
    createHarness();
    writeFileSync(testStatePath("settings.json"), "{ not json");
    expect(editInstallList("/opt/thing", true)).toBeUndefined();
    expect(readInstallList()).toBeUndefined();
  });

  it("counts a filter-object entry as installed", () => {
    createHarness();
    writeFileSync(
      testStatePath("settings.json"),
      JSON.stringify({ packages: [{ source: "/opt/thing", extensions: [] }] }),
    );
    const list = readInstallList();
    expect(list).toBeDefined();
    expect(list !== undefined && isInstalled(list, "/opt/thing")).toBe(true);
  });

  it("persists and refreshes the index range with the source", () => {
    createHarness();
    writeFileSync(
      testStatePath("settings.json"),
      JSON.stringify({ packages: ["npm:indexed@1.0.0"] }),
    );
    expect(editInstallList("npm:indexed@1.0.0", true, ">=0.5 <0.6")).toBe("updated");
    let settings = JSON.parse(readFileSync(testStatePath("settings.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(settings["packages"]).toEqual([
      { source: "npm:indexed@1.0.0", extensionApi: ">=0.5 <0.6" },
    ]);

    expect(editInstallList("npm:indexed@1.0.0", true, ">=0.5 <0.6")).toBe("unchanged");
    expect(editInstallList("npm:indexed@1.0.0", true, "0.1")).toBe("updated");
    settings = JSON.parse(readFileSync(testStatePath("settings.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(settings["packages"]).toEqual([{ source: "npm:indexed@1.0.0", extensionApi: "0.1" }]);
  });

  it("undoes only the entry the add wrote, leaving everything else in place", () => {
    createHarness();
    writeFileSync(
      testStatePath("settings.json"),
      JSON.stringify({ theme: "maple", packages: ["npm:keep-me"] }),
    );
    expect(editInstallList("npm:thing@1.0.0", true, ">=0.5 <0.6")).toBe("added");
    expect(undoInstallListAdd("npm:thing@1.0.0", ">=0.5 <0.6")).toBe("removed");
    const settings = JSON.parse(readFileSync(testStatePath("settings.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(settings["theme"]).toBe("maple");
    expect(settings["packages"]).toEqual(["npm:keep-me"]);
    // Nothing left to undo, and an entry that never matched is never touched.
    expect(undoInstallListAdd("npm:thing@1.0.0", ">=0.5 <0.6")).toBe("kept");
    expect(installedSources()).toEqual(["npm:keep-me"]);
  });

  it("keeps an entry that changed shape after the add", () => {
    createHarness();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({ packages: [] }));
    expect(editInstallList("npm:thing@1.0.0", true, ">=0.5 <0.6")).toBe("added");
    writeFileSync(
      testStatePath("settings.json"),
      JSON.stringify({
        packages: [{ source: "npm:thing@1.0.0", extensionApi: ">=0.5 <0.6", extensions: [] }],
      }),
    );
    expect(undoInstallListAdd("npm:thing@1.0.0", ">=0.5 <0.6")).toBe("kept");
    expect(installedSources()).toEqual(["npm:thing@1.0.0"]);
  });

  it("reports an unreadable settings file rather than dropping the entry", () => {
    createHarness();
    writeFileSync(testStatePath("settings.json"), "{ not json");
    expect(undoInstallListAdd("npm:thing@1.0.0")).toBeUndefined();
  });
});

describe("sypi-ext declaration", () => {
  it("refuses a directory that declares no range, and states the remedy", () => {
    const h = createHarness();
    const dir = join(h.home, "undeclared");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", sypi: { extensions: [] } }),
    );
    expect(declarationRefusal(dir)).toContain('add "extensionApi"');
  });

  it.each(["pi", "piConfig", "sypiConfig"])(
    "refuses legacy %s metadata with an owned-field remedy",
    (legacyNamespace) => {
      const h = createHarness();
      const dir = join(h.home, `legacy-${legacyNamespace}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          name: "x",
          sypi: { extensionApi: ">=0.1", extensions: ["index.ts"] },
          [legacyNamespace]: {},
        }),
      );
      const refusal = declarationRefusal(dir);
      expect(refusal).toContain("legacy manifest namespace");
      expect(refusal).toContain("remove pi, piConfig, or sypiConfig");
      expect(refusal).toContain("declare sypi.extensionApi");
    },
  );

  it("refuses a directory with no manifest at all", () => {
    const h = createHarness();
    const dir = join(h.home, "bare");
    mkdirSync(dir, { recursive: true });
    expect(declarationRefusal(dir)).toContain("has no package.json");
  });

  it("accepts a directory that declares a range", () => {
    const h = createHarness();
    const dir = join(h.home, "declared");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", sypi: { extensionApi: ">=0.1", extensions: ["index.ts"] } }),
    );
    expect(declarationRefusal(dir)).toBeUndefined();
  });

  it("refuses malformed and incompatible ranges", () => {
    const h = createHarness();
    const dir = join(h.home, "incompatible");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "x",
        sypi: { extensionApi: "roughly 0.1", extensions: ["index.ts"] },
      }),
    );
    expect(declarationRefusal(dir)).toContain("invalid extension-api range roughly 0.1");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", sypi: { extensionApi: ">=99.0", extensions: ["index.ts"] } }),
    );
    expect(declarationRefusal(dir)).toContain("but this build is 0.5");
  });

  it("refuses disagreement between the index and local package", () => {
    const h = createHarness();
    const dir = join(h.home, "mismatch");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", sypi: { extensionApi: "0.5", extensions: ["index.ts"] } }),
    );
    expect(declarationRefusal(dir, ">=0.4 <0.5")).toContain("the index says >=0.4 <0.5");
  });

  it("refuses a package that declares no usable extension module", () => {
    const h = createHarness();
    const dir = join(h.home, "inert");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", sypi: { extensionApi: "0.1", extensions: [] } }),
    );
    expect(declarationRefusal(dir)).toContain("invalid sypi package manifest");
  });

  it.each(["/tmp/index.ts", "../index.ts", "https://example.test/index.ts", "C:\\index.ts"])(
    "refuses unsafe manifest entry %s before installation",
    (entry) => {
      const h = createHarness();
      const dir = join(h.home, "unsafe");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "x", sypi: { extensionApi: ">=0.1", extensions: [entry] } }),
      );
      const refusal = declarationRefusal(dir);
      expect(refusal).toContain("unsafe sypi manifest entry");
      expect(refusal).toContain("package-relative paths");
    },
  );
});

describe("sypi-ext command and settings route", () => {
  it("keeps explicit command installs hidden and registers the Settings route", async () => {
    const h = createHarness();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    expect([...h.commands.keys()].toSorted()).toEqual(["ext", "extensions"]);
    expect(h.commands.get("ext")?.hidden).toBe(true);
    expect(h.commands.get("extensions")?.hidden).toBe(true);
    expect(h.settingsRoutes.has("extension-ext-catalog")).toBe(true);
    const route = h.settingsRoutes.get("extension-ext-catalog") as
      | { readonly content?: unknown }
      | undefined;
    expect(route?.content).toBeTypeOf("function");
    await h.runCommand("ext", "frobnicate");
    expect(h.notifications.at(-1)?.message).toContain("does not know");
    await h.runCommand("extensions", "frobnicate");
    expect(h.notifications.at(-1)?.message).toContain("settings > extensions");
  });

  it("keeps the specialized picker contract when embedded in Settings", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    const route = extensionSettingsRoute(h);
    let closes = 0;
    let renders = 0;
    const picker = route.content(h.ctx, {
      foreground: identity,
      requestRender: (): void => {
        renders += 1;
      },
      close: (): void => {
        closes += 1;
      },
    });

    const regions: RenderedRegion[] = [];
    const wide = picker.render(100, regionsAt(regions, 0)).join("\n");
    expect(wide).toContain("  third-party");
    expect(wide).toContain("description");
    expect(regions.map((region) => region.id)).toEqual([
      "extension-picker-search-input",
      "select-item-0",
      "extension-picker-detail-detail",
      "extension-picker-browse-action-toggle",
      "extension-picker-browse-action-install-selected",
      "extension-picker-browse-action-refresh",
      "extension-picker-browse-action-install-all",
    ]);

    picker.handleInput(" ");
    expect(picker.render(100).join("\n")).toContain("i/I install 1");
    expect(renders).toBeGreaterThan(0);
    expect(
      picker
        .render(20)
        .filter((line) => visibleWidth(line) > 20)
        .map(plainPickerText),
    ).toEqual([]);

    picker.handleInput("\u001b");
    expect(closes).toBe(1);
    picker.dispose();
  });

  it("installs a published index name and reloads so the host picks it up", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    const { materializations, reloads } = await runExt(h, "install extra");
    expect(reloads).toBe(1);
    expect(materializations).toEqual([
      {
        request: { source: "npm:sypi-extra@0.2.0", reason: "missing" },
        requirements: [],
        acceptance: {
          type: "accepted",
          request: { source: "npm:sypi-extra@0.2.0", reason: "missing" },
          requirements: [],
        },
      },
    ]);
    expect(installedSources()).toEqual(["npm:sypi-extra@0.2.0"]);
    const settings = JSON.parse(readFileSync(testStatePath("settings.json"), "utf8")) as Record<
      string,
      unknown
    >;
    // The argument path records the indexed extension-api contract with the
    // source, exactly like a picker install.
    expect(settings["packages"]).toEqual([
      { source: "npm:sypi-extra@0.2.0", extensionApi: ">=0.5 <0.6" },
    ]);
    expect(h.notifications.at(-1)?.level).toBe("info");
  });

  it("waits for an active conversation before reloading after install", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads, waitForIdleCalls } = await runExt(h, "install extra", undefined, {
      activeTurn: true,
    });
    expect(waitForIdleCalls).toBe(1);
    expect(reloads).toBe(1);
  });

  it("installs an indexed extension from the current checkout without fetching", async () => {
    const h = createHarness();
    execFileSync("git", ["init", "--initial-branch=feature/lazygit"], {
      cwd: h.cwd,
      stdio: "ignore",
    });
    writeFileSync(join(h.cwd, "package.json"), JSON.stringify({ name: "sypi" }));
    mkdirSync(join(h.cwd, "packages/coding-agent"), { recursive: true });
    mkdirSync(join(h.cwd, "packages/extensions"), { recursive: true });
    const packagePath = join(h.cwd, "packages/extensions/optional/sypi-extra");
    mkdirSync(packagePath, { recursive: true });
    const packageDir = realpathSync(packagePath);
    writeFileSync(
      join(packageDir, "package.json"),
      JSON.stringify({
        name: "sypi-extra",
        sypi: { extensionApi: ">=0.5 <0.6", extensions: ["index.js"] },
      }),
    );
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);

    const { materializations, reloads } = await runExt(h, "install extra");

    expect(materializations).toEqual([]);
    expect(reloads).toBe(1);
    expect(installedSources()).toEqual([packageDir]);
    expect(h.notifications.at(-1)?.message).toContain(`ext added ${packageDir}`);
  });

  it("does not write or reload when optional install confirmation is declined", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    h.queueConfirm(false);
    await h.load(registerExt);
    const { materializations, reloads } = await runExt(h, "install extra");
    expect(reloads).toBe(0);
    expect(materializations).toEqual([]);
    expect(installedSources()).toEqual([]);
    expect(h.notifications.at(-1)?.message).toBe("ext optional install cancelled");
  });

  it("discloses a runtime requirement in the confirm but keeps the receipt materializable", async () => {
    const h = createHarness();
    const indexDir = testStatePath("ext");
    mkdirSync(indexDir, { recursive: true });
    writeFileSync(
      join(indexDir, "index.json"),
      JSON.stringify({
        version: 2,
        extensions: [
          {
            name: "runtime-extra",
            extension: "sypi-runtime-extra",
            summary: "an extension with a runtime prerequisite",
            extensionApi: ">=0.5 <0.6",
            source: { kind: "remote", spec: "npm:sypi-runtime-extra@0.2.0" },
            requirements: [{ kind: "runtime", name: "node >=22" }],
            author: "A. Third Party",
          },
        ],
      }),
    );
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    const { materializations } = await runExt(h, "install runtime-extra");
    expect(h.confirmations.at(-1)?.message).toContain("runtime: node >=22");
    expect(materializations).toEqual([
      {
        request: { source: "npm:sypi-runtime-extra@0.2.0", reason: "missing" },
        requirements: [],
        acceptance: {
          type: "accepted",
          request: { source: "npm:sypi-runtime-extra@0.2.0", reason: "missing" },
          requirements: [],
        },
      },
    ]);
    expect(installedSources()).toEqual(["npm:sypi-runtime-extra@0.2.0"]);
  });

  it("refuses the unshipped legacy MySQL names and package sources", async () => {
    const h = createHarness();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    const localMysql = writeLocalExtension(h.cwd, "sypi-mysql");
    const targets = ["mysql", "npm:sypi-mysql@0.1.0", localMysql];
    for (const target of targets) {
      const { reloads } = await runExt(h, `install ${target}`);
      expect(reloads).toBe(0);
      expect(h.notifications.at(-1)?.message).toContain("is not shipped");
    }
    expect(installedSources()).toEqual([]);
  });

  it("installs by plain source, with no index entry involved", async () => {
    const h = createHarness();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "install git:github.com/user/repo@v1");
    expect(installedSources()).toEqual(["git:github.com/user/repo@v1"]);
  });

  it("passes explicit remote sources through even when the index uses their string as a name", async () => {
    const h = createHarness();
    const indexDir = testStatePath("ext");
    mkdirSync(indexDir, { recursive: true });
    const npmSource = "npm:@scope/direct@1.0.0";
    const urlSource = "https://example.invalid/direct";
    writeFileSync(
      join(indexDir, "index.json"),
      JSON.stringify({
        version: 2,
        extensions: [
          {
            name: npmSource,
            extension: "sypi-future-npm",
            summary: "must not intercept a direct source",
            extensionApi: ">=99.0",
            source: { kind: "remote", spec: "git:example.invalid/future-npm" },
            requirements: [],
            author: "A. Third Party",
          },
          {
            name: urlSource,
            extension: "sypi-future-url",
            summary: "must not intercept a direct source",
            extensionApi: ">=99.0",
            source: { kind: "remote", spec: "git:example.invalid/future-url" },
            requirements: [],
            author: "A. Third Party",
          },
        ],
      }),
    );
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, `install ${npmSource}`);
    await runExt(h, `install ${urlSource}`);
    expect(installedSources()).toEqual([npmSource, urlSource]);
  });

  it("keeps a spaced local source intact and does not resolve it as an index name", async () => {
    const h = createHarness();
    const source = join(h.home, "local extension");
    mkdirSync(source, { recursive: true });
    writeFileSync(
      join(source, "package.json"),
      JSON.stringify({ name: "local", sypi: { extensionApi: ">=0.1", extensions: ["index.ts"] } }),
    );
    const indexDir = testStatePath("ext");
    mkdirSync(indexDir, { recursive: true });
    writeFileSync(
      join(indexDir, "index.json"),
      JSON.stringify({
        version: 2,
        extensions: [
          {
            name: source,
            extension: "sypi-future-local",
            summary: "must not intercept a direct source",
            extensionApi: ">=99.0",
            source: { kind: "remote", spec: "git:example.invalid/future-local" },
            requirements: [],
            author: "A. Third Party",
          },
        ],
      }),
    );
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, `install ${source}`);
    expect(installedSources()).toEqual([source]);
  });

  it("refuses an indexed source outside this API range", async () => {
    const h = createHarness();
    const indexDir = testStatePath("ext");
    mkdirSync(indexDir, { recursive: true });
    writeFileSync(
      join(indexDir, "index.json"),
      JSON.stringify({
        version: 2,
        extensions: [
          {
            name: "future",
            extension: "sypi-future",
            summary: "requires a future API",
            extensionApi: ">=99.0",
            source: { kind: "remote", spec: "git:example.invalid/future" },
            requirements: [],
            author: "A. Third Party",
          },
        ],
      }),
    );
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "install future");
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual([]);
    expect(h.notifications.at(-1)?.message).toContain("needs extension api >=99.0");
  });

  it("removes what it installed", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "install extra");
    await runExt(h, "remove extra");
    expect(installedSources()).toEqual([]);
  });

  it("discloses and removes the versioned notify package without a product manifest edit", async () => {
    const h = createHarness();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);

    await runExt(h, "install notify");

    expect(h.confirmations).toContainEqual({
      title: "install optional extension",
      message: expect.stringContaining("npm:@synthryn/sypi-notify@0.5.0"),
    });
    expect(h.confirmations.at(-1)?.message).toContain("notify-send on Linux");
    expect(installedSources()).toEqual(["npm:@synthryn/sypi-notify@0.5.0"]);

    await runExt(h, "remove notify");

    expect(installedSources()).toEqual([]);
  });

  it("installs a catalog git entry end to end and gates it by the catalog extension field", async () => {
    const h = createHarness();
    const indexDir = testStatePath("ext");
    mkdirSync(indexDir, { recursive: true });
    const gitSource = "git:example.invalid/user/repo@v1";
    writeFileSync(
      join(indexDir, "index.json"),
      JSON.stringify({
        version: 2,
        extensions: [
          {
            name: "gitthing",
            extension: "sypi-gitthing",
            summary: "a git-pinned extension",
            extensionApi: ">=0.5 <0.6",
            source: {
              kind: "remote",
              spec: gitSource,
              integrity: "0123456789abcdef0123456789abcdef01234567",
            },
            requirements: [
              { kind: "system-tool", name: "git" },
              { kind: "runtime", name: "node >=22" },
            ],
            author: "A. Third Party",
          },
        ],
      }),
    );
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    withGate({ enabled: ["sypi-authnote"] });
    await h.load(registerExt);

    const { materializations, reloads } = await runExt(h, "install gitthing");

    expect(reloads).toBe(1);
    // The receipt carries the git source; the runtime requirement is
    // disclosed in the confirm but stays out of the package-layer receipt.
    expect(materializations).toEqual([
      {
        request: { source: gitSource, reason: "missing" },
        requirements: [{ kind: "system-tool", name: "git" }],
        acceptance: {
          type: "accepted",
          request: { source: gitSource, reason: "missing" },
          requirements: [{ kind: "system-tool", name: "git" }],
        },
      },
    ]);
    expect(h.confirmations.at(-1)?.message).toContain(gitSource);
    expect(h.confirmations.at(-1)?.message).toContain("runtime: node >=22");
    expect(installedSources()).toEqual([gitSource]);
    // The fetched source is not on disk yet, so the gate name comes from the
    // catalog's extension field, exactly like an npm entry.
    expect(h.notifications.at(-1)?.message).toContain("enabled sypi-gitthing in this profile");
    expect(gateNow()?.enabled).toContain("sypi-gitthing");
  });

  it("warns on an unknown name instead of installing it as a source", async () => {
    const h = createHarness();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "install nope");
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual([]);
    expect(h.notifications.at(-1)?.level).toBe("warning");
  });

  it("warns on a verb it does not know", async () => {
    const h = createHarness();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "frobnicate mysql");
    expect(h.notifications.at(-1)?.message).toContain("does not know");
  });

  it("forwards the picker's install receipt and reloads so the host picks it up", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    h.queueCustom({
      source: "npm:sypi-extra@0.2.0",
      message: "ext added npm:sypi-extra@0.2.0",
      ok: true,
    });
    const { reloads } = await runExtSettings(h);
    expect(reloads).toBe(1);
    expect(h.notifications.at(-1)?.message).toBe("ext added npm:sypi-extra@0.2.0");
    expect(h.notifications.at(-1)?.level).toBe("info");
    expect(h.boardFrames.at(-1)).toEqual({
      size: "full",
      title: "extensions",
      legend: [],
    });
  });

  it("warns without reloading when the picker returns a refusal receipt", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    h.queueCustom({
      source: "npm:sypi-extra@0.2.0",
      message: "ext sypi-extra needs extension api >=99.0 but this build is 0.5",
      ok: false,
    });
    const { reloads } = await runExtSettings(h);
    expect(reloads).toBe(0);
    expect(h.notifications.at(-1)?.message).toContain("needs extension api");
    expect(h.notifications.at(-1)?.level).toBe("warning");
  });

  it("does nothing when the board is dismissed", async () => {
    const h = createHarness();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExtSettings(h);
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual([]);
  });

  it("offers only the official catalog when checkout entries are filtered", async () => {
    const h = createHarness();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExtSettings(h);
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual([]);
    expect(h.notifications).toEqual([]);
  });

  it("undoes the install-list entry when the argument path's fetch fails", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({ packages: ["npm:kept@1.0.0"] }));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "install extra", () => {
      throw new Error("registry 404");
    });
    expect(reloads).toBe(0);
    // The failed source is gone; the entry that predated the attempt stays.
    expect(installedSources()).toEqual(["npm:kept@1.0.0"]);
    expect(h.notifications.at(-1)?.level).toBe("warning");
    expect(h.notifications.at(-1)?.message).toBe(
      "ext install failed for npm:sypi-extra@0.2.0: npm package is not published yet - choose script install (git:)",
    );
  });

  it("names the residue when an edit lands between the failed fetch and the undo", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "install extra", () => {
      // A hand edit (or another process) reshapes the entry mid-install; the
      // undo must not throw that away.
      writeFileSync(
        testStatePath("settings.json"),
        JSON.stringify({
          packages: [
            { source: "npm:sypi-extra@0.2.0", extensionApi: ">=0.5 <0.6", enabled: false },
          ],
        }),
      );
      throw new Error("registry 404");
    });
    expect(installedSources()).toEqual(["npm:sypi-extra@0.2.0"]);
    expect(h.notifications.at(-1)?.message).toContain("is still in the install list");
  });

  it("reports an unreadable install list rather than clobbering it", async () => {
    const h = createHarness();
    writeFileSync(testStatePath("settings.json"), "{ not json");
    await h.load(registerExt);
    await runExtSettings(h);
    expect(h.notifications.at(-1)?.level).toBe("error");
    expect(readFileSync(testStatePath("settings.json"), "utf8")).toBe("{ not json");
  });
});

const SAMPLE_SOURCE = "npm:@synthryn/sypi-sample@0.4.0";

function pickerEntry(overrides: Partial<IndexEntry> = {}): IndexEntry {
  return {
    name: "sample",
    extension: "@synthryn/sypi-sample",
    summary: "a sample extension",
    extensionApi: ">=0.5 <0.6",
    author: "unknown",
    source: { kind: "remote", spec: SAMPLE_SOURCE, integrity: "sha512-AAAA" },
    requirements: [],
    homepage: "https://github.com/Synthryn/sypi/tree/main/packages/extensions/optional/sypi-sample",
    repository: "https://github.com/Synthryn/sypi",
    ...overrides,
  };
}

function installedRow(entry: IndexEntry = pickerEntry()): PickerRow {
  return { entry, source: entrySource(entry), installed: true };
}

function availableRow(entry: IndexEntry = pickerEntry()): PickerRow {
  return { entry, source: entrySource(entry), installed: false };
}

interface PickerFakes {
  picker: ExtensionPicker;
  done: Array<PickerResult | undefined>;
  render: (width?: number) => string[];
}

function makePicker(options: {
  rows: readonly PickerRow[];
  tokenFacts?: ReadonlyMap<string, TokenFact>;
  performInstall?: PerformInstall;
  performRemove?: PerformRemove;
  debugInstallAll?: boolean;
  loadCatalog?: LoadPickerCatalog;
}): PickerFakes {
  const done: Array<PickerResult | undefined> = [];
  const picker = new ExtensionPicker({
    rows: options.rows,
    tokenFacts: options.tokenFacts ?? new Map(),
    fg: (_color, text) => text,
    requestRender: () => {},
    done: (result) => {
      done.push(result);
    },
    performInstall:
      options.performInstall ?? (async (row) => ({ message: `ext added ${row.source}`, ok: true })),
    performRemove:
      options.performRemove ?? ((row) => ({ message: `ext removed ${row.source}`, ok: true })),
    debugInstallAll: options.debugInstallAll,
    loadCatalog: options.loadCatalog,
    now: () => 0,
  });
  return {
    picker,
    done,
    render: (width = 80) => picker.render(width),
  };
}

/** Identity colouring for the mounted-board theme stub. */
const identity = (_color: unknown, text: string): string => text;
const ANSI_SGR = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-9;]*m`, "gu");

function plainPickerText(text: string): string {
  return text.replace(ANSI_SGR, "");
}

function collapsedPickerText(text: string): string {
  return plainPickerText(text)
    .replace(/[│█]/gu, " ")
    .replace(/\s+/gu, " ");
}

function compactPickerText(text: string): string {
  return plainPickerText(text).replace(/\s+/gu, "");
}

/** A capturing RenderContext: appends published regions, absolute offsets resolved. */
function regionsAt(regions: RenderedRegion[], rows: number, columns = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: region.row + rows, column: region.column + columns });
    },
    offset: (moreRows, moreColumns = 0): RenderContext =>
      regionsAt(regions, rows + moreRows, columns + moreColumns),
  };
}

function toolInfo(name: string, path: string): ToolInfo {
  return {
    name,
    description: `reads and writes ${name}`,
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
    sourceInfo: { path, source: "local", scope: "user", origin: "package" },
  };
}

describe("sypi-ext picker", () => {
  // The picker renders SelectList rows through the global theme; the harness
  // never initializes it, so headless component tests do (as sypi-memory does).
  beforeAll(() => {
    initTheme();
  });

  it("sizes to the terminal viewport, legend included, at 35 and 45 rows", () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdout, "rows");
    try {
      for (const rows of [35, 45]) {
        Object.defineProperty(process.stdout, "rows", { configurable: true, value: rows });
        for (const width of [100, 40]) {
          const { picker } = makePicker({ rows: [installedRow(), availableRow()] });
          const rendered = picker.render(width);
          expect(rendered.length, `body at ${rows} rows, width ${width}`).toBeLessThanOrEqual(rows);
          expect(rendered.at(-1)).toContain("q/esc close");
        }
      }
    } finally {
      if (descriptor === undefined) delete (process.stdout as { rows?: number }).rows;
      else Object.defineProperty(process.stdout, "rows", descriptor);
    }
  });

  it("renders the grouped list over the details pane for the selected row", () => {
    const { render } = makePicker({
      rows: [installedRow(), availableRow()],
      tokenFacts: new Map([
        [SAMPLE_SOURCE, { tokens: 152, tools: ["sample_read", "sample_write"] }],
      ]),
    });
    const text = render().join("\n");
    expect(text).toContain("third-party");
    expect(text).toContain("→ sample");
    expect(text).toContain("[installed]");
    expect(text).toContain("description");
    expect(text).toContain("a sample extension");
    expect(text).toContain("action  enter/click to remove");
    expect(text).toContain("details");
    expect(text).toContain("~152 tok/request");
    expect(collapsedPickerText(text)).toContain("always-on tool cost per request; cacheable");
    expect(collapsedPickerText(text)).toContain("sample_read, sample_write");
    expect(text).toContain("none declared");
  });

  it("shows actionable prose beside optional status, capability, and requirements", () => {
    const { render } = makePicker({
      rows: [
        availableRow(
          pickerEntry({
            summary:
              "Inspect API contracts before implementation. Use it when the endpoint shape is uncertain. Primary capability: the sample_lookup tool.",
            requirements: [{ kind: "system-tool", name: "git on PATH" }],
          }),
        ),
      ],
    });
    const text = collapsedPickerText(render(100).join("\n"));
    expect(text).toContain("Use it when the endpoint shape is uncertain.");
    expect(text).toContain("capability");
    expect(text).toContain("the sample_lookup tool.");
    expect(text).toContain("optional");
    expect(text).toContain("system-tool: git on PATH");
  });

  it("uses a bounded split browser on wide terminals", () => {
    const { picker, render } = makePicker({
      rows: [installedRow(), availableRow(pickerEntry({ name: "second" }))],
    });
    const lines = render(100);

    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(100);

    const regions: RenderedRegion[] = [];
    picker.render(100, regionsAt(regions, 0));
    const rowRegion = regions.find((region) => region.id === "select-item-0");
    const detailRegion = regions.find((region) => region.id === "extension-picker-detail-detail");
    expect(rowRegion?.column).toBe(0);
    expect(rowRegion?.width).toBeLessThan(100);
    expect(detailRegion?.column).toBeGreaterThan(rowRegion?.column ?? 0);
  });

  it("shows an em dash for an available entry with no installed code", () => {
    const { render } = makePicker({ rows: [availableRow()] });
    const text = render().join("\n");
    expect(text).toContain("third-party");
    expect(text).toContain("→ sample");
    expect(text).toContain("[available]");
    expect(text).toContain("action  enter/click to install");
    expect(text).toContain("—");
    expect(collapsedPickerText(text)).toContain("not installed - no code to measure");
  });

  it("groups core, official optional, then third-party with installed rows first", () => {
    const { render } = makePicker({
      rows: [
        availableRow(pickerEntry({ name: "zeta" })),
        installedRow(pickerEntry({ name: "alpha" })),
        availableRow(pickerEntry({ name: "gamma", official: true })),
        installedRow(pickerEntry({ name: "beta", official: true })),
        installedRow(pickerEntry({ name: "core", core: true })),
      ],
    });
    const text = render().join("\n");
    const at = (needle: string): number => text.indexOf(needle);
    expect(at("→ core [installed] · core")).toBeGreaterThanOrEqual(0);
    expect(at("beta [installed] · optional (official)")).toBeGreaterThan(at("→ core"));
    expect(at("gamma [available] · optional (official)")).toBeGreaterThan(at("beta"));
    expect(at("alpha [installed] · third-party")).toBeGreaterThan(at("gamma"));
    expect(at("zeta [available] · third-party")).toBeGreaterThan(at("alpha"));
    // A search keeps the ownership group stable within the matches.
    const second = makePicker({
      rows: [
        installedRow(pickerEntry({ name: "alpha", official: true })),
        availableRow(pickerEntry({ name: "gamma", official: true })),
      ],
    });
    for (const char of "alp") second.picker.handleInput(char);
    const filtered = second.render().join("\n");
    expect(filtered.indexOf("→ alpha")).toBeGreaterThanOrEqual(0);
    expect(filtered).not.toContain("  gamma");
  });

  it("wraps the selected description responsively without repeating summaries in the list", () => {
    const summary = "a very long description ".repeat(30).trim();
    const otherSummary = "a different extension summary";
    const { picker, render } = makePicker({
      rows: [
        availableRow(pickerEntry({ name: "alpha", summary })),
        availableRow(pickerEntry({ name: "beta", summary: otherSummary })),
      ],
    });
    for (const width of [200, 40]) {
      if (width === 40) picker.handleInput("\t");
      const lines = render(width);
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      const detail = collapsedPickerText(lines.join("\n"));
      expect(detail).toContain("a very long description a very long description");
      expect(lines.join("\n")).not.toContain(otherSummary);
    }
    picker.handleInput("\u001b[Z");
    picker.handleInput("\u001b[B");
    const selectedOther = collapsedPickerText(render().join("\n"));
    expect(selectedOther).toContain("description");
    expect(selectedOther).toContain(otherSummary);
  });

  it("enters the inline confirm step with disclosure and integrity on enter", () => {
    const { picker, render } = makePicker({ rows: [availableRow()] });
    expect(picker.cancelClaim.isActive()).toBe(false);
    picker.handleInput("\r");
    expect(picker.cancelClaim.isActive()).toBe(true);
    const text = render().join("\n");
    expect(text).toContain("install sample");
    expect(collapsedPickerText(text)).toContain("declared external requirements:");
    expect(collapsedPickerText(text)).toContain("none declared");
    expect(text).toContain("integrity: sha512-AAAA");
    expect(text).toContain("> [1] npm install");
    expect(text).toContain("[2] script install");
    expect(text).toContain("[3] local checkout (unavailable)");
    expect(text).toContain("cancel");
    expect(text).toContain("↑↓/wheel choose · enter/click confirms · esc back");
    picker.cancelClaim.settle({ kind: "keyboard", data: "\u001b" });
    expect(picker.cancelClaim.isActive()).toBe(false);
  });

  it("keeps npm, script, and local checkout as separate install channels", async () => {
    const selectedSources: string[] = [];
    const localSource = "/checkout/packages/extensions/optional/sypi-sample";
    const { picker, render } = makePicker({
      rows: [
        {
          ...availableRow(),
          localSource,
        },
      ],
      performInstall: async (row, onStage) => {
        selectedSources.push(row.source);
        onStage("done");
        return { message: `ext added ${row.source}`, ok: true };
      },
    });
    picker.handleInput("\r");
    expect(render(200).join("\n")).toContain("[2] script install");
    expect(render(200).join("\n")).toContain("[3] local checkout");
    picker.handleInput("\u001b[B");
    const scriptText = render(200).join("\n");
    expect(scriptText).toContain("> [2] script install");
    expect(scriptText).toContain("[3] local checkout");
    expect(scriptText).not.toContain(localSource);
    picker.handleInput("\r");
    await Promise.resolve();
    expect(selectedSources).toEqual([
      "git:github.com/Synthryn/sypi@master#packages/extensions/optional/sypi-sample",
    ]);
    picker.handleInput("\r");

    const local = makePicker({
      rows: [{ ...availableRow(), localSource }],
      performInstall: async (row, onStage) => {
        selectedSources.push(row.source);
        onStage("done");
        return { message: `ext added ${row.source}`, ok: true };
      },
    });
    local.picker.handleInput("\r");
    local.picker.handleInput("\u001b[B");
    local.picker.handleInput("\u001b[B");
    const localText = local.render(200).join("\n");
    expect(localText).toContain("[2] script install");
    expect(localText).toContain("> [3] local checkout");
    expect(localText).toContain(localSource);
    local.picker.handleInput("\r");
    await Promise.resolve();
    expect(selectedSources).toEqual([
      "git:github.com/Synthryn/sypi@master#packages/extensions/optional/sypi-sample",
      localSource,
    ]);
    picker.dispose();
    local.picker.dispose();
  });

  it("shows staged progress inside the picker while installing, then resolves", async () => {
    let release: ((result: { message: string; ok: boolean }) => void) | undefined;
    const { picker, done, render } = makePicker({
      rows: [availableRow()],
      performInstall: (_row, onStage) => {
        onStage("check");
        onStage("write");
        onStage("fetch");
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    });
    picker.handleInput("\r"); // enter the inline confirm step
    picker.handleInput("\r"); // accept: npm install
    const text = render().join("\n");
    expect(text).toContain("installing sample");
    expect(text).toContain("60%");
    expect(collapsedPickerText(text)).toContain("fetching pack");
    expect(collapsedPickerText(text)).toContain("install in progress - esc cannot cancel");
    expect(done).toHaveLength(0);
    release?.({ message: `ext added ${SAMPLE_SOURCE}`, ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(render().join("\n")).toContain("install results");
    picker.handleInput("\r");
    expect(done).toEqual([
      { source: SAMPLE_SOURCE, message: `ext added ${SAMPLE_SOURCE}`, ok: true },
    ]);
    picker.dispose();
  });

  it("marks several rows and installs them in order with a visible receipt", async () => {
    const installed: string[] = [];
    const alpha = availableRow(
      pickerEntry({
        name: "alpha",
        source: { kind: "remote", spec: "npm:@synthryn/sypi-alpha@0.4.0", integrity: "sha512-A" },
      }),
    );
    const beta = availableRow(
      pickerEntry({
        name: "beta",
        source: { kind: "remote", spec: "npm:@synthryn/sypi-beta@0.4.0", integrity: "sha512-B" },
      }),
    );
    const localAlpha = "/checkout/packages/extensions/optional/sypi-alpha";
    const localBeta = "/checkout/packages/extensions/optional/sypi-beta";
    const alphaWithLocal = { ...alpha, localSource: localAlpha };
    const betaWithLocal = { ...beta, localSource: localBeta };
    const { picker, done, render } = makePicker({
      rows: [alphaWithLocal, betaWithLocal],
      performInstall: async (row, onStage) => {
        installed.push(row.entry.name);
        onStage("done");
        return { message: `ext added ${row.source}`, ok: row.entry.name === "alpha" };
      },
    });

    picker.handleInput(" ");
    picker.handleInput("\u001b[B");
    picker.handleInput(" ");
    expect(render().join("\n")).toContain("*");
    picker.handleInput("I");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(installed).toEqual(["alpha", "beta"]);
    expect(compactPickerText(render().join("\n"))).toContain(localAlpha);
    expect(compactPickerText(render().join("\n"))).toContain(localBeta);
    expect(render().join("\n")).toContain("install results");
    expect(render().join("\n")).toContain("[ok]");
    expect(render().join("\n")).toContain("[failed]");
    expect(done).toHaveLength(0);

    picker.handleInput("\r");
    expect(done[0]?.ok).toBe(false);
    expect(done[0]?.results).toHaveLength(2);
    picker.dispose();
  });

  it("confirms a debug install-all queue for local checkout rows", async () => {
    const installed: string[] = [];
    const alpha = "/checkout/packages/extensions/optional/sypi-alpha";
    const beta = "/checkout/packages/extensions/optional/sypi-beta";
    const { picker, render } = makePicker({
      rows: [
        { ...availableRow(pickerEntry({ name: "alpha" })), localSource: alpha },
        { ...availableRow(pickerEntry({ name: "beta" })), localSource: beta },
        availableRow(pickerEntry({ name: "remote" })),
      ],
      debugInstallAll: true,
      performInstall: async (row, onStage) => {
        installed.push(row.source);
        onStage("done");
        return { message: `ext added ${row.source}`, ok: true };
      },
    });

    expect(render().join("\n")).toContain("A install all (debug)");
    picker.handleInput("A");
    expect(collapsedPickerText(render().join("\n"))).toContain(
      "install 2 local checkout extensions?",
    );
    picker.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(installed).toEqual([alpha, beta]);
    expect(render().join("\n")).toContain("install results");
    picker.dispose();
  });

  it("esc from the confirm step returns to browse", () => {
    const { picker, render } = makePicker({ rows: [availableRow()] });
    picker.handleInput("\r");
    picker.handleInput("\u001b");
    const text = render().join("\n");
    expect(text).not.toContain("npm install");
    expect(text).not.toContain("declared external requirements");
    expect(text).toContain("context cost");
  });

  it("executes the Git source beside npm instead of showing instructions", async () => {
    let installedSource: string | undefined;
    const { picker, render } = makePicker({
      rows: [availableRow()],
      performInstall: async (row, onStage) => {
        installedSource = row.source;
        onStage("done");
        return { message: `ext added ${row.source}`, ok: true };
      },
    });
    picker.handleInput("\r");
    expect(render().join("\n")).toContain("script install");
    picker.handleInput("\u001b[B");
    const confirm = render(200).join("\n");
    expect(confirm).toContain("source");
    expect(confirm).toContain(
      "git:github.com/Synthryn/sypi@master#packages/extensions/optional/sypi-sample",
    );
    picker.handleInput("\r");
    await Promise.resolve();
    expect(installedSource).toBe(
      "git:github.com/Synthryn/sypi@master#packages/extensions/optional/sypi-sample",
    );
  });

  it("esc from the browse list dismisses the board", () => {
    const { picker, done } = makePicker({ rows: [availableRow()] });
    picker.handleInput("\u001b");
    expect(done).toEqual([undefined]);
  });

  it("confirms before removing an installed row, then removes through the seam", () => {
    const { picker, done, render } = makePicker({
      rows: [installedRow()],
      performRemove: (row) => ({ message: `ext removed ${row.source}`, ok: true }),
    });
    picker.handleInput("\r");
    // One enter opens the confirm step; nothing has been removed yet.
    expect(done).toHaveLength(0);
    const text = render().join("\n");
    expect(text).toContain("remove sample");
    expect(compactPickerText(text)).toContain(`drops${SAMPLE_SOURCE}`);
    expect(collapsedPickerText(text)).toContain("from your extension settings");
    expect(text).toContain("> [y] remove now");
    expect(text).toContain("cancel");
    picker.handleInput("\r");
    expect(done).toEqual([
      { source: SAMPLE_SOURCE, message: `ext removed ${SAMPLE_SOURCE}`, ok: true },
    ]);
  });

  it("cancelling the remove confirm leaves the extension alone", () => {
    let removes = 0;
    const { picker, done, render } = makePicker({
      rows: [installedRow()],
      performRemove: (row) => {
        removes += 1;
        return { message: `ext removed ${row.source}`, ok: true };
      },
    });
    picker.handleInput("\r");
    picker.handleInput("\u001b[A"); // move to "cancel"
    picker.handleInput("\r");
    expect(removes).toBe(0);
    expect(done).toHaveLength(0);
    expect(render().join("\n")).toContain("context cost");
  });

  it("esc from the remove confirm returns to browse without removing", () => {
    let removes = 0;
    const { picker, done, render } = makePicker({
      rows: [installedRow()],
      performRemove: (row) => {
        removes += 1;
        return { message: `ext removed ${row.source}`, ok: true };
      },
    });
    picker.handleInput("\r");
    picker.handleInput("\u001b");
    expect(removes).toBe(0);
    expect(done).toHaveLength(0);
    expect(render().join("\n")).not.toContain("remove now");
  });

  it("expands the focused pane on a narrow terminal", () => {
    const { picker, render } = makePicker({
      rows: [installedRow(), availableRow()],
      tokenFacts: new Map([[SAMPLE_SOURCE, { tokens: 12, tools: [] }]]),
    });
    expect(render(40).join("\n")).toContain("→ sample");
    picker.handleInput("\t");
    const text = collapsedPickerText(render(40).join("\n"));
    expect(text).toContain("extensions · sample");
    expect(text).toContain("no tools registered - commands cost nothing");
  });

  it("filters the list live as the search query is typed", () => {
    const { picker, render } = makePicker({
      rows: [availableRow(), availableRow(pickerEntry({ name: "other", summary: "a web tool" }))],
    });
    picker.handleInput("w");
    let text = render().join("\n");
    expect(text).toContain("search: w");
    expect(text).not.toContain("  sample");
    expect(text).toContain("→ other");
    picker.handleInput("z");
    text = render().join("\n");
    expect(text).toContain("search: wz");
    expect(text).not.toContain("  other");
    picker.handleInput("\u007f");
    text = render().join("\n");
    expect(text).toContain("search: w");
    expect(text).toContain("→ other");
  });

  it("matches every whitespace token across catalog fields", () => {
    const alpha = availableRow(
      pickerEntry({
        name: "alpha",
        summary: "browser automation for extension authors",
        tags: ["maintainer"],
      }),
    );
    const beta = availableRow(
      pickerEntry({
        name: "beta",
        summary: "browser storage inspection",
        tags: ["storage"],
      }),
    );
    const { picker, render } = makePicker({ rows: [alpha, beta] });

    for (const character of "browser maintainer") picker.handleInput(character);

    const text = render().join("\n");
    expect(text).toContain("search: browser maintainer");
    expect(text).toContain("→ alpha");
    expect(text).not.toContain("beta [available]");
  });

  it("shows refresh errors and empty recovery through the shared async state", async () => {
    let attempts = 0;
    const loadCatalog: LoadPickerCatalog = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("catalog temporarily unavailable");
      return {
        rows: [],
        tokenFacts: new Map(),
        catalogNote: "0 available",
        debugInstallAll: false,
      };
    };
    const { picker, render } = makePicker({ rows: [availableRow()], loadCatalog });

    picker.handleInput("r");
    expect(render().join("\n")).toContain("loading options");
    await Promise.resolve();
    await Promise.resolve();
    expect(render().join("\n")).toContain("catalog temporarily unavailable");

    const retryRegions: RenderedRegion[] = [];
    picker.render(80, regionsAt(retryRegions, 0));
    const retry = retryRegions.find((region) => region.id === "async-searchable-picker-retry");
    expect(retry).toBeDefined();
    retry?.handlePointer({ kind: "activate", row: 0, column: 0 });
    await Promise.resolve();
    await Promise.resolve();
    expect(render().join("\n")).toContain("no installable extensions");
  });

  it("preserves the selected catalog value across refresh", async () => {
    const alpha = availableRow(pickerEntry({ name: "alpha" }));
    const beta = availableRow(pickerEntry({ name: "beta" }));
    const gamma = availableRow(pickerEntry({ name: "gamma" }));
    const loadCatalog: LoadPickerCatalog = async () => ({
      rows: [{ ...beta, installed: true }, gamma],
      tokenFacts: new Map(),
      catalogNote: "2 available",
      debugInstallAll: false,
    });
    const { picker, render } = makePicker({ rows: [alpha, beta], loadCatalog });
    picker.handleInput("\u001b[B");
    expect(render().join("\n")).toContain("→ beta [available]");

    picker.handleInput("r");
    await Promise.resolve();
    await Promise.resolve();

    const text = render().join("\n");
    expect(text).toContain("→ beta [installed]");
    expect(text).toContain("gamma [available]");
    expect(text).not.toContain("alpha [available]");
  });

  it("shows a picker-owned empty state when a search matches nothing", () => {
    const { picker, render } = makePicker({ rows: [availableRow()] });
    picker.handleInput("z");
    picker.handleInput("z");
    const text = render().join("\n");
    expect(text).toContain("no extensions match zz");
    expect(text).toContain("esc clears");
    expect(text).not.toContain("no matching commands");
    picker.handleInput("\u001b");
    expect(render().join("\n")).toContain("→ sample");
  });

  it("derives the footer legend from the binding table and advertises q", () => {
    const { render } = makePicker({ rows: [availableRow()] });
    expect(render().at(-1)).toContain("q/esc close");
    const original = getKeybindings();
    try {
      setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS, { "tui.select.confirm": "ctrl+o" }));
      expect(render().join("\n")).toContain("ctrl+o/click installs");
    } finally {
      setKeybindings(original);
    }
  });

  it("names what enter does on the selected row rather than both at once", () => {
    expect(
      makePicker({ rows: [availableRow()] })
        .render()
        .at(-1),
    ).toContain("enter/click installs");
    const installed = makePicker({ rows: [installedRow()] })
      .render()
      .at(-1);
    expect(installed).toContain("enter/click removes");
    expect(installed).not.toContain("installs");
  });

  it("wraps the legend instead of truncating it at a capped width", () => {
    // 40 columns cannot hold the browse legend on one line; every advertised
    // key still has to survive, wrapped rather than cut mid-word.
    const lines = makePicker({ rows: [availableRow()] }).render(40);
    const legend = lines.slice(lines.findIndex((line) => line.includes("↑↓/wheel move")));
    expect(legend.length).toBeGreaterThan(1);
    expect(legend.join(" ")).toContain("q/esc close");
    for (const line of legend) {
      expect(line).not.toContain("…");
      expect(line.length).toBeLessThanOrEqual(40);
    }
  });

  it("shows one legend on the mounted board, not the frame's default hint too", async () => {
    let framed: string[] = [];
    const custom = (
      factory: (
        tui: { requestRender(): void },
        theme: { fg: typeof identity; bg: typeof identity; bold(text: string): string },
        keybindings: KeybindingsManager,
        done: (result: PickerResult | undefined) => void,
      ) => Component,
    ): Promise<PickerResult | undefined> =>
      new Promise((resolve) => {
        const component = factory(
          { requestRender: (): void => {} },
          { fg: identity, bg: identity, bold: (text) => text },
          new KeybindingsManager(TUI_KEYBINDINGS),
          resolve,
        );
        framed = component.render(80);
        component.handleInput?.("\u001b");
      });
    const ctx = { ui: { custom } } as unknown as Pick<ExtensionContext, "ui">;
    await mountBoard<PickerResult | undefined>(
      ctx,
      (done, host) =>
        new ExtensionPicker({
          rows: [availableRow()],
          tokenFacts: new Map(),
          fg: host.fg,
          requestRender: host.requestRender,
          done,
          performInstall: async (row) => ({ message: `ext added ${row.source}`, ok: true }),
          performRemove: (row) => ({ message: `ext removed ${row.source}`, ok: true }),
        }),
      { height: "centered", title: "extensions", legend: () => [""] },
    );
    const text = framed.join("\n");
    expect(text).not.toContain("enter select");
    expect(text.split("q/esc close")).toHaveLength(2);
  });

  it("renders a core entry as installed with no install action to take", () => {
    const { picker, done, render } = makePicker({
      rows: [availableRow(pickerEntry({ core: true }))],
    });
    const text = render().join("\n");
    expect(text).toContain("  core");
    expect(text).toContain("→ sample");
    expect(text).not.toContain("  available");
    expect(collapsedPickerText(text)).toContain("core - ships in product");
    expect(collapsedPickerText(text)).toContain(
      "official entry - source pinned and integrity-checked at install",
    );
    expect(collapsedPickerText(text)).toContain("ships in product - nothing to install");
    // Enter offers nothing to confirm, so the legend never advertises it.
    expect(render().at(-1)).not.toContain("installs");
    picker.handleInput("\r");
    expect(done).toHaveLength(0);
    expect(render().join("\n")).not.toContain("install sample");
  });

  it("attributes a core entry's tools to the bundled tier directory", () => {
    const facts = measureTokenFacts(
      [availableRow(pickerEntry({ core: true }))],
      [
        toolInfo("sample_read", "/app/dist/bundled-extensions/sypi-sample/index.js"),
        toolInfo("foreign_tool", "/app/dist/bundled-extensions/sypi-other/index.js"),
      ],
    );
    expect(facts.get(SAMPLE_SOURCE)?.tools).toEqual(["sample_read"]);
  });

  it("publishes pointer regions for list rows and the active side pane", () => {
    const { picker } = makePicker({
      rows: [availableRow(), availableRow(pickerEntry({ name: "other" }))],
    });
    const browsing: RenderedRegion[] = [];
    picker.render(80, regionsAt(browsing, 0));
    expect(browsing.map((region) => region.id)).toEqual([
      "extension-picker-search-input",
      "select-item-0",
      "select-item-1",
      "extension-picker-detail-detail",
      "extension-picker-browse-action-toggle",
      "extension-picker-browse-action-install-selected",
    ]);
    const rowRegions = browsing.filter((region) => region.id.startsWith("select-item-"));
    // Each compact row sits under the group header and occupies one line.
    expect(rowRegions[1]?.row).toBe((rowRegions[0]?.row ?? 0) + 1);
    expect(rowRegions.map((region) => region.height)).toEqual([1, 1]);

    rowRegions[0]?.handlePointer({ kind: "scroll", row: 0, column: 0, delta: -1 });
    expect(picker.render(80).join("\n")).toContain("→ other");
    rowRegions[0]?.handlePointer({ kind: "scroll", row: 0, column: 0, delta: 1 });
    expect(picker.render(80).join("\n")).toContain("→ sample");

    // A click matches Enter: it selects the hit row and opens confirmation.
    rowRegions[0]?.handlePointer({ kind: "activate", row: 0, column: 0 });
    expect(picker.render(80).join("\n")).toContain("install other");
    const confirming: RenderedRegion[] = [];
    picker.render(80, regionsAt(confirming, 0));
    expect(confirming.map((region) => region.id)).toContain("extension-picker-confirm-cancel");
    confirming
      .find((region) => region.id === "extension-picker-confirm-cancel")
      ?.handlePointer({ kind: "activate", row: 0, column: 0 });
    expect(picker.render(80).join("\n")).not.toContain("install other");
  });

  it("publishes clickable row regions through the mounted centered board", async () => {
    const regions: RenderedRegion[] = [];
    const custom = (
      factory: (
        tui: { requestRender(): void },
        theme: { fg: typeof identity; bg: typeof identity; bold(text: string): string },
        keybindings: KeybindingsManager,
        done: (result: PickerResult | undefined) => void,
      ) => Component,
    ): Promise<PickerResult | undefined> =>
      new Promise((resolve) => {
        const component = factory(
          { requestRender: (): void => {} },
          { fg: identity, bg: identity, bold: (text) => text },
          new KeybindingsManager(TUI_KEYBINDINGS),
          resolve,
        );
        component.render(80, regionsAt(regions, 0));
        regions
          .find((region) => region.id === "select-item-0")
          ?.handlePointer({ kind: "activate", row: 0, column: 0 });
        expect(component.render(80).join("\n")).toContain("install other");
        component.handleInput?.("\u001b");
        component.handleInput?.("\u001b");
      });
    const ctx = { ui: { custom } } as unknown as Pick<ExtensionContext, "ui">;
    const chosen = await mountBoard<PickerResult | undefined>(
      ctx,
      (done, host) =>
        new ExtensionPicker({
          rows: [availableRow(), availableRow(pickerEntry({ name: "other" }))],
          tokenFacts: new Map(),
          fg: host.fg,
          requestRender: host.requestRender,
          done,
          performInstall: async (row) => ({ message: `ext added ${row.source}`, ok: true }),
          performRemove: (row) => ({ message: `ext removed ${row.source}`, ok: true }),
        }),
      { height: "centered", title: "extensions" },
    );
    expect(chosen).toBeUndefined();
    const rowRegions = regions.filter((region) => region.id.startsWith("select-item-"));
    expect(rowRegions).toHaveLength(2);
    expect(rowRegions.map((region) => region.column)).toEqual([2, 2]);
    expect(rowRegions[1]?.row).toBe((rowRegions[0]?.row ?? 0) + 1);
    expect(regions.map((region) => region.id)).toContain("extension-picker-search-input");
  });

  it("esc clears the search before dismissing the board", () => {
    const { picker, done } = makePicker({
      rows: [availableRow(), availableRow(pickerEntry({ name: "other" }))],
    });
    picker.handleInput("o");
    expect(done).toHaveLength(0);
    picker.handleInput("\u001b");
    expect(done).toHaveLength(0);
    picker.handleInput("\u001b");
    expect(done).toEqual([undefined]);
  });

  it("shows the listing token cost for an available entry and the live cost when installed", () => {
    const entry = pickerEntry({ tokenCost: 150 });
    const available = makePicker({ rows: [availableRow(entry)] })
      .render()
      .join("\n");
    expect(collapsedPickerText(available)).toContain("~150 tok/request (listing)");
    expect(collapsedPickerText(available)).toContain(
      "catalog estimate from registered tool schemas",
    );
    const installed = makePicker({
      rows: [installedRow(entry)],
      tokenFacts: new Map([[SAMPLE_SOURCE, { tokens: 152, tools: [] }]]),
    })
      .render()
      .join("\n");
    expect(installed).toContain("~152 tok/request");
    expect(installed).not.toContain("(listing)");
  });

  it("badges a core entry and shows its category and docs links", () => {
    const { render } = makePicker({
      rows: [
        availableRow(
          pickerEntry({
            core: true,
            category: "workflow",
            homepage: "https://example.test/thing",
            docs: "https://example.test/thing/README.md",
          }),
        ),
      ],
    });
    const text = render().join("\n");
    expect(text).toContain("core sample");
    expect(collapsedPickerText(text)).toContain("core - ships in product");
    expect(text).toContain("category");
    expect(compactPickerText(text)).toContain("https://example.test/thing");
    expect(collapsedPickerText(text)).toContain("docs");
    expect(collapsedPickerText(text).replaceAll(" ", "")).toContain("README.md");
  });

  it("shows author, license, and the trust line in the info pane", () => {
    const { render } = makePicker({
      rows: [availableRow(pickerEntry({ author: "A. Third Party", license: "MIT" }))],
    });
    const text = render().join("\n");
    expect(text).toContain("author");
    expect(text).toContain("A. Third Party");
    expect(text).toContain("license");
    expect(text).toContain("MIT");
    expect(collapsedPickerText(text)).toContain("third-party - not reviewed or verified by");
    expect(text).not.toContain("official entry");
    const official = makePicker({ rows: [availableRow(pickerEntry({ official: true }))] })
      .render()
      .join("\n");
    expect(collapsedPickerText(official)).toContain("official entry - source pinned and");
    expect(collapsedPickerText(official)).toContain("integrity-checked at install");
    expect(official).not.toContain("third-party - not reviewed or verified by sypi");
  });

  it("hides the extension api field when the entry records none", () => {
    const { render } = makePicker({
      rows: [availableRow(pickerEntry({ extensionApi: "" }))],
    });
    const text = render().join("\n");
    expect(text).not.toContain("extension api");
  });

  it("discloses the trust statement in the install confirm", () => {
    const { picker, render } = makePicker({ rows: [availableRow()] });
    picker.handleInput("\r");
    const text = render().join("\n");
    expect(collapsedPickerText(text)).toContain("third-party code not reviewed or verified by");
    expect(collapsedPickerText(text)).toContain("sypi. it will run with your user privileges.");
    expect(text).toContain("author");
    expect(text).toContain("unknown");
    const official = makePicker({ rows: [availableRow(pickerEntry({ official: true }))] });
    official.picker.handleInput("\r");
    const officialText = collapsedPickerText(official.render().join("\n"));
    expect(officialText).toContain("indexed and pinned by sypi - the recorded");
    expect(officialText).toContain("integrity is verified at install. it will run");
    expect(officialText).toContain("your user privileges.");
  });

  it("discloses runtime requirements in the confirm step", () => {
    const { picker, render } = makePicker({
      rows: [availableRow(pickerEntry({ requirements: [{ kind: "runtime", name: "node >=22" }] }))],
    });
    picker.handleInput("\r");
    const text = render().join("\n");
    expect(collapsedPickerText(text)).toContain("runtime: node >=22");
  });

  it("measures each installed tool's wire shape and ignores foreign tools", () => {
    const facts = measureTokenFacts(
      [installedRow()],
      [
        toolInfo("sample_read", "/app/node_modules/@synthryn/sypi-sample/index.ts"),
        toolInfo("foreign_tool", "/app/node_modules/@synthryn/sypi-other/index.ts"),
      ],
    );
    const fact = facts.get(SAMPLE_SOURCE);
    expect(fact?.tools).toEqual(["sample_read"]);
    expect(fact?.tokens).toBeGreaterThan(0);
  });

  it("attributes a local source by its resolved directory", () => {
    const rows: PickerRow[] = [
      {
        entry: pickerEntry({ source: { kind: "remote", spec: "/opt/sample" } }),
        source: "/opt/sample",
        installed: true,
      },
    ];
    const facts = measureTokenFacts(rows, [toolInfo("sample_read", "/opt/sample/index.ts")]);
    expect(facts.get("/opt/sample")?.tools).toEqual(["sample_read"]);
  });

  it("leaves an available row without a token fact", () => {
    const facts = measureTokenFacts(
      [availableRow()],
      [toolInfo("sample_read", "/app/node_modules/@synthryn/sypi-sample/index.ts")],
    );
    expect(facts.size).toBe(0);
  });

  it("estimates a tool's provider-wire tokens as a positive count", () => {
    expect(
      toolWireTokens({
        name: "sample_read",
        description: "reads a sample",
        parameters: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        },
      }),
    ).toBeGreaterThan(0);
  });
});

describe("sypi-ext board", () => {
  beforeAll(() => {
    initTheme();
  });

  it("leaves the install list unchanged when the picker's fetch fails", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExtBoard(
      h,
      async (component) => {
        component.handleInput?.("\r"); // open the install confirm
        component.handleInput?.("\r"); // accept: npm install
        await Promise.resolve();
        await Promise.resolve();
        component.handleInput?.("\r"); // close the visible failure receipt
      },
      () => {
        throw new Error("registry 404");
      },
    );
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual([]);
    const settings = JSON.parse(readFileSync(testStatePath("settings.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(settings["packages"]).toEqual([]);
    expect(h.notifications.at(-1)?.level).toBe("warning");
    expect(h.notifications.at(-1)?.message).toBe(
      "ext install failed for npm:sypi-extra@0.2.0: npm package is not published yet - choose script install (git:)",
    );
  });

  it("keeps an installed extension when the remove confirm is dismissed", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(
      testStatePath("settings.json"),
      JSON.stringify({ packages: ["npm:sypi-extra@0.2.0"] }),
    );
    await h.load(registerExt);
    const { reloads } = await runExtBoard(
      h,
      (component) => {
        component.handleInput?.("\r"); // opens the remove confirm, removes nothing
        component.handleInput?.("\u001b"); // back to browse
        component.handleInput?.("\u001b"); // dismiss the board
      },
      () => Promise.reject(new Error("no fetch expected")),
    );
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual(["npm:sypi-extra@0.2.0"]);
  });

  it("lists an installed third-party source the catalog does not index", async () => {
    const h = createHarness();
    const pkgDir = testStatePath("npm", "node_modules", "third-party-ext");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({
        name: "third-party-ext",
        description: "a third-party extension nobody cataloged",
        author: "A. Third Party",
        license: "MIT",
        sypi: { extensionApi: ">=0.1", extensions: ["index.js"] },
      }),
    );
    writeFileSync(
      testStatePath("settings.json"),
      JSON.stringify({ packages: ["npm:third-party-ext@1.2.3"] }),
    );
    await h.load(registerExt);
    let rendered: string[] = [];
    await runExtBoard(
      h,
      (component) => {
        // Search narrows the list to the synthesized row and selects it.
        for (const char of "third") component.handleInput?.(char);
        rendered = component.render(80);
        component.handleInput?.("\u001b"); // clears the search
        component.handleInput?.("\u001b"); // dismisses the board
      },
      () => Promise.reject(new Error("no fetch expected")),
    );
    const text = rendered.join("\n");
    expect(text).toContain("  third-party");
    expect(text).toContain("third-party-ext");
    expect(compactPickerText(text)).toContain("npm:third-party-ext@1.2.3");
    expect(text).toContain("A. Third Party");
    expect(collapsedPickerText(text)).toContain("third-party - not reviewed or verified by");
  });
});

describe("sypi-ext synthesized rows", () => {
  it("derives entry tags from declared sypi tags first, then npm keywords, deduped and normalized", () => {
    createHarness();
    const pkgDir = testStatePath("npm", "node_modules", "tagged-ext");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({
        name: "tagged-ext",
        keywords: ["Docs", " docs ", "API", "docs"],
        sypi: {
          tags: ["WORKFLOW", "workflow", "Search"],
          extensionApi: ">=0.1",
          extensions: ["index.js"],
        },
      }),
    );

    const entry = synthesizeEntry("npm:tagged-ext@1.0.0", testStatePath(""));

    expect(entry.tags).toEqual(["workflow", "search", "docs", "api"]);
  });

  it("omits tags when a package declares none and keywords derive none", () => {
    createHarness();
    const pkgDir = testStatePath("npm", "node_modules", "untagged-ext");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({
        name: "untagged-ext",
        sypi: { extensionApi: ">=0.1", extensions: ["index.js"] },
      }),
    );

    const entry = synthesizeEntry("npm:untagged-ext@1.0.0", testStatePath(""));

    expect(entry.tags).toBeUndefined();
  });

  it("reads npm keywords and declared sypi tags from an installed package", () => {
    createHarness();
    const pkgDir = testStatePath("npm", "node_modules", "readable-ext");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({
        name: "readable-ext",
        keywords: ["alpha"],
        sypi: { tags: ["beta"], extensionApi: ">=0.1", extensions: ["index.js"] },
      }),
    );

    const manifest = installedManifest("npm:readable-ext@1.0.0", testStatePath(""));

    expect(manifest).toMatchObject({ name: "readable-ext", keywords: ["alpha"], tags: ["beta"] });
  });

  it("ignores keywords and sypi tags fields that are not string arrays", () => {
    createHarness();
    const pkgDir = testStatePath("npm", "node_modules", "malformed-ext");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({
        name: "malformed-ext",
        keywords: [1, "ok"],
        sypi: { tags: "beta", extensionApi: ">=0.1", extensions: ["index.js"] },
      }),
    );

    const manifest = installedManifest("npm:malformed-ext@1.0.0", testStatePath(""));

    expect(manifest?.keywords).toBeUndefined();
    expect(manifest?.tags).toBeUndefined();
  });

  it("normalizes and dedupes across declared tags and keywords", () => {
    expect(deriveEntryTags([" Foo ", "foo"], ["FOO", "bar", ""])).toEqual(["foo", "bar"]);
    expect(deriveEntryTags(undefined, undefined)).toEqual([]);
  });
});

/** Give the active profile an extension gate, then read back what it holds. */
function withGate(gate: TestToggleGate): void {
  writeTestProfile({ name: "trusted", extensions: gate });
}

function gateNow(): TestToggleGate | undefined {
  return readTestProfile("trusted")?.extensions;
}

describe("sypi-ext gate bookkeeping", () => {
  it("names the gate entries a source contributes", () => {
    const h = createHarness();
    const localSwagger = writeLocalExtension(h.cwd, "sypi-swagger");
    expect(gateNamesFor(localSwagger, h.cwd)).toEqual(["sypi-swagger"]);
    expect(gateNamesFor("git:github.com/user/repo", process.cwd())).toEqual([]);
  });

  it("resolves the gate name of an indexed git source from the catalog extension field", () => {
    const h = createHarness();
    const gitSource = "git:example.invalid/user/repo@v1";
    const indexDir = testStatePath("ext");
    mkdirSync(indexDir, { recursive: true });
    writeFileSync(
      join(indexDir, "index.json"),
      JSON.stringify({
        version: 2,
        extensions: [
          {
            name: "gitthing",
            extension: "sypi-gitthing",
            summary: "a git-pinned extension",
            extensionApi: ">=0.5 <0.6",
            source: { kind: "remote", spec: gitSource },
            requirements: [],
            author: "A. Third Party",
          },
        ],
      }),
    );
    expect(gateNamesFor(gitSource, h.cwd)).toEqual(["sypi-gitthing"]);
  });

  it("reads the gate names of a fetched git source from the managed install", () => {
    const h = createHarness();
    const gitSource = "git:example.invalid/user/repo@v1";
    const dir = testStatePath("git", "example.invalid", "user", "repo");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "sypi-remote",
        sypi: { extensionApi: ">=0.1", extensions: ["index.js", "lib/helper.js"] },
      }),
    );
    expect(gateNamesFor(gitSource, h.cwd)).toEqual(["repo", "helper"]);
    // Nothing fetched yet: no managed install, no gate names.
    expect(gateNamesFor("git:example.invalid/other/repo", h.cwd)).toEqual([]);
  });

  it("adds an installed extension to a whitelist that predates it", () => {
    const h = createHarness();
    withGate({ enabled: ["sypi-authnote"] });
    expect(recordChoice("sypi-swagger", true, h.cwd)).toBe("enabled");
    expect(gateNow()?.enabled).toEqual(["sypi-authnote", "sypi-swagger"]);
  });

  it("clears a stale blacklist entry on install", () => {
    const h = createHarness();
    withGate({ disabled: ["sypi-swagger"] });
    expect(recordChoice("sypi-swagger", true, h.cwd)).toBe("enabled");
    expect(gateNow()?.disabled).toEqual([]);
  });

  it("leaves a gate that already allows the extension alone", () => {
    const h = createHarness();
    withGate({ disabled: ["sypi-web"] });
    expect(recordChoice("sypi-swagger", true, h.cwd)).toBe("untouched");
    expect(gateNow()?.disabled).toEqual(["sypi-web"]);
  });

  it("invents no gate for a profile that has none", () => {
    const h = createHarness();
    writeTestProfile({ name: "trusted" });
    expect(recordChoice("sypi-swagger", true, h.cwd)).toBe("untouched");
    expect(gateNow()).toBeUndefined();
  });

  it("forgets the name on removal rather than disabling it", () => {
    const h = createHarness();
    withGate({ enabled: ["sypi-authnote", "sypi-swagger"] });
    expect(recordChoice("sypi-swagger", false, h.cwd)).toBe("forgotten");
    expect(gateNow()?.enabled).toEqual(["sypi-authnote"]);
  });

  it("leaves no blacklist residue that would bite on reinstall", () => {
    const h = createHarness();
    withGate({ disabled: [] });
    recordChoice("sypi-swagger", false, h.cwd);
    expect(gateNow()?.disabled).toEqual([]);
    expect(recordChoice("sypi-swagger", true, h.cwd)).toBe("untouched");
  });

  it("says so in the receipt when installing wrote to the gate", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    withGate({ enabled: ["sypi-authnote"] });
    await h.load(registerExt);
    await runExt(h, "install extra");
    expect(h.notifications.at(-1)?.message).toContain("enabled sypi-extra in this profile");
    expect(gateNow()?.enabled).toContain("sypi-extra");
  });

  it("keeps the receipt quiet when no gate edit was needed", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(testStatePath("settings.json"), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "install extra");
    expect(h.notifications.at(-1)?.message).not.toContain("enabled");
  });
});
