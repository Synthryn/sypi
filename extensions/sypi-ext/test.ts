import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext, RequirementDisclosure } from "@synthryn/sypi-coding-agent";
import { beforeEach, describe, expect, it } from "vitest";
import { readProfile, type ToggleGate, writeProfile } from "../../core/profile.ts";
import { resetStateCache } from "../../core/state.ts";
import {
  settingsPath,
  sypiHome,
  sweepTranspileCache,
  transpileCacheDir,
} from "../../core/paths.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import {
  declarationRefusal,
  editInstallList,
  entrySource,
  gatedOffInstalls,
  gateNamesFor,
  isInstalled,
  isRemoteSource,
  looksLikeSource,
  readIndex,
  readInstallList,
  recordChoice,
  seedIndex,
} from "./catalog.ts";
import { gateWarning, registerExt, requirementDisclosure, transpileCacheMb } from "./index.ts";

/** Run `/ext` with a scripted command ctx: `reload` stubbed and counted. */
async function runExt(
  h: Harness,
  args: string,
  overlay?: string,
): Promise<{ materializations: RequirementDisclosure[]; reloads: number }> {
  const command = h.commands.get("ext");
  if (command === undefined) throw new Error("ext command not registered");
  let reloads = 0;
  const materializations: RequirementDisclosure[] = [];
  const base = h.ctx as unknown as Record<string, unknown>;
  const ctx = {
    ...base,
    reload: (): Promise<void> => {
      reloads += 1;
      return Promise.resolve();
    },
    materializeOptionalPackage: async (receipt: RequirementDisclosure): Promise<void> => {
      materializations.push(receipt);
      editInstallList(receipt.request.source, true);
    },
    ui: {
      ...(base["ui"] as Record<string, unknown>),
      custom: (): Promise<string | undefined> => Promise.resolve(overlay),
    },
  } as unknown as ExtensionContext;
  await command.handler(args, ctx);
  return { materializations, reloads };
}

function installedSources(): string[] {
  const list = readInstallList();
  return list === undefined ? [] : [...list.sources];
}

function writeRemoteIndex(): void {
  const indexDir = join(sypiHome(), "ext");
  mkdirSync(indexDir, { recursive: true });
  writeFileSync(
    join(indexDir, "index.json"),
    JSON.stringify({
      version: 1,
      extensions: [
        {
          name: "extra",
          extension: "sypi-extra",
          summary: "a packaged optional extension",
          extensionApi: ">=0.2 <0.3",
          source: { kind: "remote", spec: "npm:sypi-extra@0.2.0" },
          requirements: [],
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
  "ember",
  "notify",
  "minimax-provider",
  "ast-edit",
  "cacheaudit",
  "checkpoint",
  "hashline",
  "code-intel",
  "context",
  "codegraph",
  "goal",
  "loopguard",
  "redact",
  "osc",
  "scratch",
  "slashguard",
  "playbook",
  "slop",
  "tasks",
  "plan",
  "telemetry",
  "digest",
  "drift",
  "stdin",
  "tracker",
  "view",
];

describe("sypi-ext index", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("offers only declared versioned optional sources", () => {
    createHarness();
    const index = readIndex(process.cwd());
    expect(index.extensions).toHaveLength(OFFICIAL_NAMES.length);
    expect(index.extensions.find((entry) => entry.name === "ember")).toMatchObject({
      name: "ember",
      extension: "@synthryn/sypi-theme-pack-ember",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-theme-pack-ember@0.2.0",
        integrity:
          "sha512-wB2sF3pRaWCtVzMloBtu1xDgJQbvSAfMdvpPt2mhYPliepCZIdzZ8rWFv/LAMsxOfFxgo3YY6KT1PSDyLcT5+A==",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "notify")).toMatchObject({
      name: "notify",
      extension: "@synthryn/sypi-notify",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-notify@0.2.0",
        integrity:
          "sha512-voB4hBEN9ouCVfefzAGARemZH3rkl4h2EL3LTITjWohwhk87ftvYUrFV/EaagsW9G9S5XRbMKrHuULQRCe8mJg==",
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
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-hashline@0.2.0",
        integrity:
          "sha512-BdVqsBeSlhay7cRJu8Je6hKWBwaQaYuiiav3LHzZYG/NN2q9CdKkogyVd4hrglaqlvqrtY2ZagrMNmV6vTGhXA==",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "code-intel")).toMatchObject({
      name: "code-intel",
      extension: "@synthryn/sypi-code-intel",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-code-intel@0.2.0",
        integrity:
          "sha512-WBHeeQUSFVfRS65kF4VfVC2nhG4B7taDDTkZvkMbZsvKLqFjJ4aVUZNtPCkE5tw7XMHl1eFXE0YMbsAzMJVUgw==",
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
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-codegraph@0.2.0",
        integrity:
          "sha512-wk0Vv9MyfKNSAVlFo9nJdi0P6GW7h408MIUwL+jMK5E9gYKvN365ahNHtyxXvj8rPPOLKs/l+OPGksHPNakQ3A==",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "telemetry")).toMatchObject({
      name: "telemetry",
      extension: "@synthryn/sypi-telemetry",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-telemetry@0.2.0",
        integrity:
          "sha512-Tk64Je60tLc85cCN9Ldp4jJm7dj+S/r9SUfdJh6QSLOgDMaunGrmX1Jr7jwjlSTntst68HKfFw2Rn7sL5CM+Eg==",
      },
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "system-tool", name: "Node.js >=22.5.0 for SQLite recording" },
      ],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "digest")).toMatchObject({
      name: "digest",
      extension: "@synthryn/sypi-digest",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-digest@0.2.0",
        integrity:
          "sha512-bYTibrSmjxpFfSwaxujGxAFSW4BjvGyeGoMiUXB/RdDkjMX5af06GA3j6JtpgYswcoGLlXQE69FfAGqAL2yg0A==",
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
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-slashguard@0.2.0",
        integrity:
          "sha512-syG3tU19BkFrsRdRLnu8OJhGOY37/6O8ouBOiGaWHxeUxXPOe9lI4EN7Ea+LPafyepPqNjUcT8/JrHeRfHtp7A==",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "stdin")).toMatchObject({
      name: "stdin",
      extension: "@synthryn/sypi-stdin",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-stdin@0.2.0",
        integrity:
          "sha512-afGMaIbPUq3VTL6Fbs5erQ8YbQm/jxHHpJJoY4VUjzq/Zm1D9pv4IVxCiP92LogOSUS6v930klXaqxJsQ4n/YA==",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
    expect(index.extensions.find((entry) => entry.name === "slop")).toMatchObject({
      name: "slop",
      extension: "@synthryn/sypi-slop",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-slop@0.2.0",
        integrity:
          "sha512-4jPMC7KIgLNHIe+EqbPgTGSFg4fkkKnkHMNV1ovDSTQdUURo10nVBI4s2aqEkx8IubfouIXbwQekVSPD6GP/3Q==",
      },
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "system-tool", name: "git on PATH" },
      ],
      official: true,
    });
  });

  it("returns a declared remote source without resolving a local path", () => {
    expect(
      entrySource({
        name: "published",
        extension: "sypi-published",
        summary: "published optional",
        extensionApi: ">=0.1",
        source: { kind: "remote", spec: "npm:sypi-published@0.2.0" },
        requirements: [],
      }),
    ).toBe("npm:sypi-published@0.2.0");
  });

  it("seeds no checkout-relative entry and leaves a user's edits alone", () => {
    createHarness();
    const target = join(sypiHome(), "ext", "index.json");
    seedIndex();
    expect(JSON.parse(readFileSync(target, "utf8"))).toMatchObject({
      version: 1,
      extensions: OFFICIAL_NAMES.map((name) => ({ name, official: true })),
    });
    writeFileSync(target, JSON.stringify({ version: 1, extensions: [] }));
    seedIndex();
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ version: 1, extensions: [] });
  });

  it("lets the global copy win over the bundle", () => {
    const h = createHarness();
    mkdirSync(join(sypiHome(), "ext"), { recursive: true });
    writeFileSync(
      join(sypiHome(), "ext", "index.json"),
      JSON.stringify({
        version: 1,
        extensions: [
          {
            name: "local",
            extension: "sypi-local",
            summary: "an entry only the global copy knows",
            extensionApi: ">=0.1",
            source: { kind: "remote", spec: "git:example.invalid/user/repo" },
            requirements: [],
          },
        ],
      }),
    );
    expect(readIndex(h.cwd).extensions.map((e) => e.name)).toEqual(["local"]);
  });

  it("fails closed on a stale checkout-relative index", () => {
    const h = createHarness();
    const indexDir = join(sypiHome(), "ext");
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
    mkdirSync(join(sypiHome(), "ext"), { recursive: true });
    writeFileSync(join(sypiHome(), "ext", "index.json"), "{ not json");
    expect(readIndex(h.cwd).extensions.map((entry) => entry.name)).toEqual(OFFICIAL_NAMES);
  });

  it("rejects a legacy index entry without explicit requirements", () => {
    const h = createHarness();
    mkdirSync(join(sypiHome(), "ext"), { recursive: true });
    writeFileSync(
      join(sypiHome(), "ext", "index.json"),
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
    const indexDir = join(sypiHome(), "ext");
    mkdirSync(indexDir, { recursive: true });
    const valid = {
      name: "official",
      extension: "@synthryn/official",
      summary: "official optional",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/official@0.1.0",
        integrity:
          "sha512-qHy05LIA9Jrnlis8/DV9i6tQAIiMGTX/QjzlL4Jtb377KlsToA99WxkrJ1T1QJLLR5y8IkvzGt7IBuKeiPBbhA==",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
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
        JSON.stringify({ version: 1, extensions: [entry] }),
      );
      expect(readIndex(h.cwd).extensions.map((candidate) => candidate.name)).toEqual(
        OFFICIAL_NAMES,
      );
    }
  });

  it("accepts every supported requirement kind", () => {
    const h = createHarness();
    mkdirSync(join(sypiHome(), "ext"), { recursive: true });
    writeFileSync(
      join(sypiHome(), "ext", "index.json"),
      JSON.stringify({
        version: 1,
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
            ],
          },
        ],
      }),
    );
    expect(readIndex(h.cwd).extensions[0]?.requirements).toHaveLength(5);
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
    expect(requirementDisclosure("./local", undefined)).toContain("requirements are unknown");
  });
});

describe("sypi-ext install list", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("adds and drops one source, leaving every other setting untouched", () => {
    createHarness();
    writeFileSync(settingsPath(), JSON.stringify({ theme: "maple", packages: ["npm:keep-me"] }));
    expect(editInstallList("/opt/thing", true)).toBe("added");
    expect(editInstallList("/opt/thing", true)).toBe("unchanged");
    expect(installedSources()).toEqual(["npm:keep-me", "/opt/thing"]);
    expect(editInstallList("/opt/thing", false)).toBe("removed");
    expect(editInstallList("/opt/thing", false)).toBe("unchanged");
    const settings = JSON.parse(readFileSync(settingsPath(), "utf8")) as Record<string, unknown>;
    expect(settings["theme"]).toBe("maple");
    expect(settings["packages"]).toEqual(["npm:keep-me"]);
  });

  it("refuses to touch an unreadable settings file", () => {
    createHarness();
    writeFileSync(settingsPath(), "{ not json");
    expect(editInstallList("/opt/thing", true)).toBeUndefined();
    expect(readInstallList()).toBeUndefined();
  });

  it("counts a filter-object entry as installed", () => {
    createHarness();
    writeFileSync(
      settingsPath(),
      JSON.stringify({ packages: [{ source: "/opt/thing", extensions: [] }] }),
    );
    const list = readInstallList();
    expect(list).toBeDefined();
    expect(list !== undefined && isInstalled(list, "/opt/thing")).toBe(true);
  });

  it("persists and refreshes the index range with the source", () => {
    createHarness();
    writeFileSync(settingsPath(), JSON.stringify({ packages: ["npm:indexed@1.0.0"] }));
    expect(editInstallList("npm:indexed@1.0.0", true, ">=0.2 <0.3")).toBe("updated");
    let settings = JSON.parse(readFileSync(settingsPath(), "utf8")) as Record<string, unknown>;
    expect(settings["packages"]).toEqual([
      { source: "npm:indexed@1.0.0", extensionApi: ">=0.2 <0.3" },
    ]);

    expect(editInstallList("npm:indexed@1.0.0", true, ">=0.2 <0.3")).toBe("unchanged");
    expect(editInstallList("npm:indexed@1.0.0", true, "0.1")).toBe("updated");
    settings = JSON.parse(readFileSync(settingsPath(), "utf8")) as Record<string, unknown>;
    expect(settings["packages"]).toEqual([{ source: "npm:indexed@1.0.0", extensionApi: "0.1" }]);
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
    expect(declarationRefusal(dir)).toContain("but this build is 0.2");
  });

  it("refuses disagreement between the index and local package", () => {
    const h = createHarness();
    const dir = join(h.home, "mismatch");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", sypi: { extensionApi: "0.2", extensions: ["index.ts"] } }),
    );
    expect(declarationRefusal(dir, ">=0.2 <0.3")).toContain("the index says >=0.2 <0.3");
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

describe("sypi-ext command", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("installs a published index name and reloads so the host picks it up", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(settingsPath(), JSON.stringify({}));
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
    const settings = JSON.parse(readFileSync(settingsPath(), "utf8")) as Record<string, unknown>;
    expect(settings["packages"]).toEqual(["npm:sypi-extra@0.2.0"]);
    expect(h.notifications.at(-1)?.level).toBe("info");
  });

  it("does not write or reload when optional install confirmation is declined", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(settingsPath(), JSON.stringify({}));
    h.queueConfirm(false);
    await h.load(registerExt);
    const { materializations, reloads } = await runExt(h, "install extra");
    expect(reloads).toBe(0);
    expect(materializations).toEqual([]);
    expect(installedSources()).toEqual([]);
    expect(h.notifications.at(-1)?.message).toBe("ext optional install cancelled");
  });

  it("refuses the unshipped legacy MySQL names and package sources", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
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
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "install git:github.com/user/repo@v1");
    expect(installedSources()).toEqual(["git:github.com/user/repo@v1"]);
  });

  it("passes explicit remote sources through even when the index uses their string as a name", async () => {
    const h = createHarness();
    const indexDir = join(sypiHome(), "ext");
    mkdirSync(indexDir, { recursive: true });
    const npmSource = "npm:@scope/direct@1.0.0";
    const urlSource = "https://example.invalid/direct";
    writeFileSync(
      join(indexDir, "index.json"),
      JSON.stringify({
        version: 1,
        extensions: [
          {
            name: npmSource,
            extension: "sypi-future-npm",
            summary: "must not intercept a direct source",
            extensionApi: ">=99.0",
            source: { kind: "remote", spec: "git:example.invalid/future-npm" },
            requirements: [],
          },
          {
            name: urlSource,
            extension: "sypi-future-url",
            summary: "must not intercept a direct source",
            extensionApi: ">=99.0",
            source: { kind: "remote", spec: "git:example.invalid/future-url" },
            requirements: [],
          },
        ],
      }),
    );
    writeFileSync(settingsPath(), JSON.stringify({}));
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
    const indexDir = join(sypiHome(), "ext");
    mkdirSync(indexDir, { recursive: true });
    writeFileSync(
      join(indexDir, "index.json"),
      JSON.stringify({
        version: 1,
        extensions: [
          {
            name: source,
            extension: "sypi-future-local",
            summary: "must not intercept a direct source",
            extensionApi: ">=99.0",
            source: { kind: "remote", spec: "git:example.invalid/future-local" },
            requirements: [],
          },
        ],
      }),
    );
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, `install ${source}`);
    expect(installedSources()).toEqual([source]);
  });

  it("refuses an indexed source outside this API range", async () => {
    const h = createHarness();
    const indexDir = join(sypiHome(), "ext");
    mkdirSync(indexDir, { recursive: true });
    writeFileSync(
      join(indexDir, "index.json"),
      JSON.stringify({
        version: 1,
        extensions: [
          {
            name: "future",
            extension: "sypi-future",
            summary: "requires a future API",
            extensionApi: ">=99.0",
            source: { kind: "remote", spec: "git:example.invalid/future" },
            requirements: [],
          },
        ],
      }),
    );
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "install future");
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual([]);
    expect(h.notifications.at(-1)?.message).toContain("needs extension api >=99.0");
  });

  it("removes what it installed", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "install extra");
    await runExt(h, "remove extra");
    expect(installedSources()).toEqual([]);
  });

  it("discloses and removes the versioned notify package without a product manifest edit", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);

    await runExt(h, "install notify");

    expect(h.confirmations).toContainEqual({
      title: "install optional extension",
      message: expect.stringContaining("npm:@synthryn/sypi-notify@0.3.0"),
    });
    expect(h.confirmations.at(-1)?.message).toContain("notify-send on Linux");
    expect(installedSources()).toEqual(["npm:@synthryn/sypi-notify@0.3.0"]);

    await runExt(h, "remove notify");

    expect(installedSources()).toEqual([]);
  });

  it("warns on an unknown name instead of installing it as a source", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "install nope");
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual([]);
    expect(h.notifications.at(-1)?.level).toBe("warning");
  });

  it("warns on a verb it does not know", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "frobnicate mysql");
    expect(h.notifications.at(-1)?.message).toContain("does not know");
  });

  it("toggles the row the board returns", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "", "extra");
    expect(reloads).toBe(1);
    expect(installedSources()).toEqual(["npm:sypi-extra@0.2.0"]);
  });

  it("does nothing when the board is dismissed", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "");
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual([]);
  });

  it("offers only the official catalog when checkout entries are filtered", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "");
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual([]);
    expect(h.notifications).toEqual([]);
  });

  it("reports an unreadable install list rather than clobbering it", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), "{ not json");
    await h.load(registerExt);
    await runExt(h, "");
    expect(h.notifications.at(-1)?.level).toBe("error");
    expect(readFileSync(settingsPath(), "utf8")).toBe("{ not json");
  });
});

/** Give the active profile an extension gate, then read back what it holds. */
function withGate(gate: ToggleGate): void {
  writeProfile({ name: "personal", extensions: gate });
}

function gateNow(): ToggleGate | undefined {
  return readProfile("personal")?.extensions;
}

describe("sypi-ext gate bookkeeping", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("names the gate entries a source contributes", () => {
    const h = createHarness();
    const localSwagger = writeLocalExtension(h.cwd, "sypi-swagger");
    expect(gateNamesFor(localSwagger, h.cwd)).toEqual(["sypi-swagger"]);
    expect(gateNamesFor("git:github.com/user/repo", process.cwd())).toEqual([]);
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
    writeProfile({ name: "personal" });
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
    writeFileSync(settingsPath(), JSON.stringify({}));
    withGate({ enabled: ["sypi-authnote"] });
    await h.load(registerExt);
    await runExt(h, "install extra");
    expect(h.notifications.at(-1)?.message).toContain("enabled sypi-extra in this profile");
    expect(gateNow()?.enabled).toContain("sypi-extra");
  });

  it("keeps the receipt quiet when no gate edit was needed", async () => {
    const h = createHarness();
    writeRemoteIndex();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "install extra");
    expect(h.notifications.at(-1)?.message).not.toContain("enabled");
  });
});

describe("sypi-ext startup warning", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("names an install a whitelist is hiding, and explains why", () => {
    const h = createHarness();
    const localSwagger = writeLocalExtension(h.cwd, "sypi-swagger");
    writeFileSync(settingsPath(), JSON.stringify({ packages: [localSwagger] }));
    withGate({ enabled: ["sypi-authnote"] });
    expect(gatedOffInstalls(h.cwd).names).toEqual(["sypi-swagger"]);
    const warning = gateWarning(h.cwd);
    expect(warning).toContain("sypi-swagger");
    expect(warning).toContain("whitelist");
  });

  it("explains a blacklist differently, since the user named the thing", () => {
    const h = createHarness();
    const localSwagger = writeLocalExtension(h.cwd, "sypi-swagger");
    writeFileSync(settingsPath(), JSON.stringify({ packages: [localSwagger] }));
    withGate({ disabled: ["sypi-swagger"] });
    expect(gateWarning(h.cwd)).toContain("this profile disables them");
  });

  it("stays silent when every install is running", () => {
    const h = createHarness();
    const localSwagger = writeLocalExtension(h.cwd, "sypi-swagger");
    writeFileSync(settingsPath(), JSON.stringify({ packages: [localSwagger] }));
    withGate({ enabled: ["sypi-swagger"] });
    expect(gateWarning(h.cwd)).toBeUndefined();
  });

  it("warns on session start, not only on demand", async () => {
    const h = createHarness();
    const localSwagger = writeLocalExtension(h.cwd, "sypi-swagger");
    writeFileSync(settingsPath(), JSON.stringify({ packages: [localSwagger] }));
    withGate({ enabled: ["sypi-authnote"] });
    await h.load(registerExt);
    await h.emit("session_start", {});
    expect(h.notifications.at(-1)?.level).toBe("warning");
    expect(h.notifications.at(-1)?.message).toContain("sypi-swagger");
  });
});

/** Write `mb` megabytes into the transpile cache under `name`, aged `ageDays`. */
function cacheEntry(name: string, mb: number, ageDays: number): string {
  const dir = transpileCacheDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, "x".repeat(mb * 1024 * 1024));
  const when = new Date(Date.now() - ageDays * 86_400_000);
  utimesSync(file, when, when);
  return file;
}

describe("sypi-ext transpile cache", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("leaves a cache under the bound alone", () => {
    createHarness();
    cacheEntry("a.mjs", 1, 30);
    cacheEntry("b.mjs", 1, 1);
    expect(sweepTranspileCache(8)).toEqual([]);
    expect(readdirSync(transpileCacheDir()).toSorted()).toEqual(["a.mjs", "b.mjs"]);
  });

  it("trims back under the bound, oldest write first", () => {
    createHarness();
    cacheEntry("oldest.mjs", 2, 90);
    cacheEntry("older.mjs", 2, 30);
    cacheEntry("newest.mjs", 2, 0);
    expect(sweepTranspileCache(5)).toEqual(["oldest.mjs"]);
    expect(readdirSync(transpileCacheDir()).toSorted()).toEqual(["newest.mjs", "older.mjs"]);
  });

  it("keeps everything at 0, and never throws on a cache that is not there", () => {
    createHarness();
    cacheEntry("a.mjs", 2, 90);
    expect(sweepTranspileCache(0)).toEqual([]);
    expect(sweepTranspileCache(-1)).toEqual([]);
    rmSync(transpileCacheDir(), { recursive: true, force: true });
    expect(sweepTranspileCache(1)).toEqual([]);
  });

  it("takes the bound from the profile, defaulting to 32", () => {
    const h = createHarness();
    expect(transpileCacheMb(h.cwd)).toBe(32);
    writeProfile({ name: "personal", ext: { transpileCacheMb: 4 } });
    expect(transpileCacheMb(h.cwd)).toBe(4);
    writeProfile({ name: "personal", ext: { transpileCacheMb: -1 } });
    expect(transpileCacheMb(h.cwd)).toBe(32);
  });

  it("sweeps after session start rather than during it", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", ext: { transpileCacheMb: 1 } });
    cacheEntry("stale.mjs", 2, 90);
    await h.load(registerExt);
    await h.emit("session_start", {});
    expect(readdirSync(transpileCacheDir())).toEqual(["stale.mjs"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readdirSync(transpileCacheDir())).toEqual([]);
  });
});
