/**
 * The core/optional boundary and the extension-API range refusal, asserted
 * against the shipped manifest rather than described in prose.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { discoverAndLoadExtensions } from "@synthryn/sypi-coding-agent";
import {
  contextFillPercent,
  discoverGate,
  EXTENSION_API_VERSION,
  isStructuredReportRecord,
  satisfiesExtensionApi,
} from "@synthryn/sypi-coding-agent/extension-api";
import { afterEach, describe, expect, it } from "vitest";
import { declaredEntries, kitRootExtensionApiRange } from "../scripts/bundle-extensions.ts";
import { parseArgs } from "../packages/coding-agent/src/cli/args.ts";
import { getBuiltinSlashCommandNames } from "../packages/coding-agent/src/core/command-manifest.ts";
import {
  BUILTIN_SLASH_COMMAND_ALIASES,
  findUnknownSlashCommand,
} from "../packages/coding-agent/src/core/slash-commands.ts";
import { loadRegistry } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

interface ProductManifest {
  kind: "product";
  stateDir?: unknown;
}

interface OptionalManifest {
  kind: "optional";
  extensionApi?: unknown;
  extensions?: unknown;
}

interface OptionalManifestFields {
  extensionApi?: unknown;
  extensions?: unknown;
}

function readSypi(path: string): ProductManifest | OptionalManifest {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  const sypi = (parsed as { sypi?: unknown }).sypi;
  if (typeof sypi !== "object" || sypi === null) return { kind: "optional" };
  const manifest = sypi as { stateDir?: unknown; extensionApi?: unknown; extensions?: unknown };
  if ("stateDir" in manifest) return { kind: "product", stateDir: manifest.stateDir };
  return {
    kind: "optional",
    extensionApi: manifest.extensionApi,
    extensions: manifest.extensions,
  };
}

function isProductManifest(
  manifest: ProductManifest | OptionalManifest,
): manifest is ProductManifest {
  return manifest.kind === "product";
}

function isOptionalManifest(
  manifest: ProductManifest | OptionalManifest,
): manifest is OptionalManifest {
  return manifest.kind === "optional";
}

const productManifest = readSypi(join(ROOT, "package.json"));

const exampleOptionalManifests = [
  "packages/coding-agent/examples/extensions/custom-provider-anthropic/package.json",
  "packages/coding-agent/examples/extensions/custom-provider-gitlab-duo/package.json",
  "packages/coding-agent/examples/extensions/gondolin/package.json",
  "packages/coding-agent/examples/extensions/sandbox/package.json",
] as const;

interface IndexEntry {
  name: string;
  extension: string;
  extensionApi: string;
  source: { kind: string; path?: string; spec?: string };
}

const index = JSON.parse(
  readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
) as {
  version: number;
  extensions: IndexEntry[];
};

const BUNDLED_EXTENSION_API_RANGE = ">=0.3 <0.4";
const NEXT_EXTENSION_API_REVISION = "0.4";

/**
 * Optional commands the documentation may name. Each pair is a proof
 * obligation: the suite below loads the owning package and fails unless the
 * command registers, so a name reaches the docs only with a working route.
 */
const PUBLIC_OPTIONAL_COMMANDS = [
  ["ast-edit", "ast-edit"],
  ["atlassian", "atlassian"],
  ["budget", "budget"],
  ["context", "context"],
  ["goal", "goal"],
  ["mcp", "mcp"],
  ["md", "view"],
  ["memory", "memory"],
  ["minimax", "minimax-provider"],
  ["mysql", "mysql"],
  ["plan", "plan"],
  ["skills", "skills"],
  ["slop", "slop"],
  ["tasks", "tasks"],
  ["tokens", "context"],
  ["undo", "checkpoint"],
] as const;

function markdownFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(path);
    return entry.isFile() && entry.name.endsWith(".md") ? [path] : [];
  });
}

function documentedSlashCommands(): string[] {
  const files = [join(ROOT, "README.md"), ...markdownFiles(join(ROOT, "site/docs"))];
  const commands = new Set<string>();
  for (const file of files) {
    let fenced = false;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.startsWith("```")) {
        fenced = !fenced;
        continue;
      }
      // A command name carries no `/`, so a token that keeps going into one is
      // an absolute path (`/etc/passwd`), not an advertised command.
      if (fenced) {
        const command = /^\s*\/([a-z][a-z0-9-]*)\b(?!\/)/u.exec(line)?.[1];
        if (command !== undefined) commands.add(command);
      }
      for (const match of line.matchAll(/`\/([a-z][a-z0-9-]*)\b(?!\/)/gu)) {
        const command = match[1];
        if (command !== undefined) commands.add(command);
      }
    }
  }
  return [...commands].toSorted();
}

const temporary: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-boundary-"));
  temporary.push(dir);
  return dir;
}

/** A package on disk declaring `range`, whose one extension records that it ran. */
function packageDeclaring(range: unknown, marker: string): string {
  const dir = join(tempDir(), "pkg");
  mkdirSync(dir, { recursive: true });
  const sypi: OptionalManifestFields = { extensions: ["index.ts"] };
  if (range !== undefined) sypi.extensionApi = range;
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: basename(dir), sypi }));
  writeFileSync(
    join(dir, "index.ts"),
    `export default function (pi) { pi.registerCommand("${marker}", {}); }\n`,
  );
  return dir;
}

afterEach(() => {
  while (temporary.length > 0) {
    const dir = temporary.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("the product manifest", () => {
  it("declares the product state directory", () => {
    expect(isProductManifest(productManifest)).toBe(true);
    if (!isProductManifest(productManifest)) return;
    expect(productManifest.stateDir).toBe(".sypi");
  });

  it("does not combine product metadata with optional extension entries", () => {
    expect(isProductManifest(productManifest)).toBe(true);
    if (!isProductManifest(productManifest)) return;
    expect("extensionApi" in productManifest).toBe(false);
    expect("extensions" in productManifest).toBe(false);
  });
});

describe("advertised command contracts", () => {
  const registry = loadRegistry(ROOT);

  it("keeps the built-in slash table aligned with the command registry", () => {
    const registered = getBuiltinSlashCommandNames().toSorted();
    const declared = registry.commands
      .filter((command) => command.surface === "builtin" && command.kind === "command")
      .map((command) => command.name)
      .toSorted();
    expect(registered).toEqual(declared);
  });

  it("parses documented CLI examples", () => {
    expect(parseArgs(["--model", "provider/model"]).model).toBe("provider/model");
    expect(parseArgs(["--version"]).version).toBe(true);
    expect(parseArgs(["--tools", "read,bash"]).tools).toEqual(["read", "bash"]);
  });

  it("does not advertise a slash command without a shipped or optional route", () => {
    // `/skill:<name>` is registered per discovered skill, so the route is the
    // prefix rather than a fixed name; the unknown-command guard proves it.
    expect(findUnknownSlashCommand("/skill:release-notes", [])).toBeUndefined();
    const available = new Set([
      "skill",
      // Hidden builtins dispatch, so the guard's name list is the route set.
      ...getBuiltinSlashCommandNames(),
      ...BUILTIN_SLASH_COMMAND_ALIASES.map((alias) => alias.name),
      ...registry.commands
        .filter(
          (command) =>
            (command.surface.startsWith("extensions/") ||
              command.surface.startsWith("packages/extensions/")) &&
            command.optional !== true &&
            command.kind !== "rejected",
        )
        .map((command) => command.name),
      ...PUBLIC_OPTIONAL_COMMANDS.map(([command]) => command),
    ]);
    const missing = documentedSlashCommands().filter((command) => !available.has(command));
    expect(missing).toEqual([]);
  });
});

describe("optional example manifests", () => {
  it("use the owned sypi namespace", () => {
    for (const relativePath of exampleOptionalManifests) {
      const parsed: unknown = JSON.parse(readFileSync(join(ROOT, relativePath), "utf8"));
      expect(typeof parsed).toBe("object");
      expect(parsed).not.toBeNull();
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      const packageJson = parsed as { pi?: unknown; sypi?: unknown };
      expect(packageJson.pi, relativePath).toBeUndefined();
      expect(packageJson.sypi, relativePath).toEqual({
        extensionApi: ">=0.3 <0.4",
        extensions: ["./index.ts"],
      });
    }
  });
});

describe("the extension index", () => {
  it("keeps every materialized bundled manifest aligned with its index range", () => {
    for (const entry of index.extensions) {
      if (entry.source.kind !== "bundled") continue;
      expect(entry.source.kind).toBe("bundled");
      const path = entry.source.path;
      expect(path).toBeDefined();
      const manifest = readSypi(join(ROOT, path ?? "", "package.json"));
      expect(isOptionalManifest(manifest)).toBe(true);
      if (!isOptionalManifest(manifest)) continue;
      const declared = manifest.extensionApi;
      expect(declared, `${entry.name} declares no range`).toBe(entry.extensionApi);
    }
  });

  it("bounds every bundled declaration to the active provisional family", () => {
    for (const entry of index.extensions) {
      expect(entry.extensionApi, entry.name).toBe(BUNDLED_EXTENSION_API_RANGE);
      expect(satisfiesExtensionApi(EXTENSION_API_VERSION, entry.extensionApi), entry.name).toBe(
        true,
      );
      expect(
        satisfiesExtensionApi(NEXT_EXTENSION_API_REVISION, entry.extensionApi),
        entry.name,
      ).toBe(false);
    }
  });

  it("names each entry's own directory", () => {
    for (const entry of index.extensions) {
      if (entry.source.kind !== "bundled") continue;
      expect(basename(entry.source.path ?? "")).toBe(entry.extension);
    }
  });

  it("keeps remote entries out of checkout loading", () => {
    const ember = index.extensions.find((entry) => entry.name === "ember");
    expect(ember).toBeDefined();
    if (ember === undefined) return;
    expect(ember.source.kind).toBe("remote");
    expect(ember.source.path).toBeUndefined();
    expect(ember.source.spec).toBe("npm:@synthryn/sypi-theme-pack-ember@0.4.0");
  });
});

describe("the extension-api range gate", () => {
  it("exports the active version from the stable package SDK", () => {
    expect(EXTENSION_API_VERSION).toBe("0.3");
  });

  it("gives the bundled kit root a range that admits the build staging it", () => {
    const range = kitRootExtensionApiRange();
    expect(range).toBe(BUNDLED_EXTENSION_API_RANGE);
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, range)).toBe(true);
    expect(satisfiesExtensionApi(NEXT_EXTENSION_API_REVISION, range)).toBe(false);
  });

  it("stages every declared entry of a tier member", () => {
    const dir = join(tempDir(), "pkg");
    mkdirSync(join(dir, "tasks"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", sypi: { extensions: ["index.js", "tasks/index.js"] } }),
    );
    writeFileSync(join(dir, "index.js"), "");
    writeFileSync(join(dir, "tasks", "index.js"), "");
    expect(declaredEntries(dir)).toEqual(["index.js", "tasks/index.js"]);
  });

  it.each([
    ["an entry that is not on disk", { extensions: ["index.js", "gone.js"] }, /gone\.js/u],
    ["no declared entry", { extensions: [] }, /declares no sypi\.extensions/u],
    ["no sypi block", undefined, /declares no sypi\.extensions/u],
    ["a non-string entry", { extensions: [1] }, /non-string/u],
  ])("refuses to stage a tier member with %s", (_name, sypi, message) => {
    const dir = join(tempDir(), "pkg");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", sypi }));
    writeFileSync(join(dir, "index.js"), "");
    expect(() => declaredEntries(dir)).toThrow(message);
  });

  it("refuses to stage a tier member whose manifest cannot be read", () => {
    const dir = join(tempDir(), "pkg");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), "{ not json");
    expect(() => declaredEntries(dir)).toThrow(/is unreadable/u);
  });

  it("resolves the stable SDK through the extension loader", async () => {
    const dir = packageDeclaring(`>=${EXTENSION_API_VERSION}`, "sdk-version");
    writeFileSync(
      join(dir, "index.ts"),
      `import { EXTENSION_API_VERSION } from "@synthryn/sypi-coding-agent/extension-api";
export default function (pi) {
  pi.registerCommand("sdk-version", { description: EXTENSION_API_VERSION, handler: async () => {} });
}
`,
    );
    const result = await discoverAndLoadExtensions([dir], dir, tempDir());
    expect(result.errors).toEqual([]);
    expect(result.extensions[0]?.commands.get("sdk-version")?.description).toBe(
      EXTENSION_API_VERSION,
    );
  });

  it("loads a package whose declared range covers this build", async () => {
    const dir = packageDeclaring(`>=${EXTENSION_API_VERSION}`, "in-range");
    const result = await discoverAndLoadExtensions([dir], dir, tempDir());
    expect(result.errors).toEqual([]);
    expect(result.extensions).toHaveLength(1);
  });

  it("refuses a package whose declared range excludes this build, naming both", async () => {
    const dir = packageDeclaring(">=99.0", "out-of-range");
    const result = await discoverAndLoadExtensions([dir], dir, tempDir());
    expect(result.extensions).toEqual([]);
    expect(result.errors).toHaveLength(1);
    const error = result.errors[0]?.error ?? "";
    expect(error).toContain(">=99.0");
    expect(error).toContain(EXTENSION_API_VERSION);
  });

  it("refuses a range it cannot parse rather than guessing what it meant", async () => {
    const dir = packageDeclaring("roughly 0.1ish", "unparseable");
    const result = await discoverAndLoadExtensions([dir], dir, tempDir());
    expect(result.extensions).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.error).toContain("invalid sypi.extensionApi declaration");
  });

  it("refuses a package with no declaration and states the remedy", async () => {
    const dir = join(tempDir(), "pkg");
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: basename(dir) }));
    writeFileSync(
      join(dir, "index.ts"),
      'export default function (pi) { pi.registerCommand("undeclared", {}); }\n',
    );
    const result = await discoverAndLoadExtensions([dir], dir, tempDir());
    expect(result.extensions).toEqual([]);
    expect(result.errors[0]?.error).toContain("does not declare sypi.extensionApi");
    expect(result.errors[0]?.error).toContain("update the extension package");
  });

  it("refuses a non-string declaration", async () => {
    const dir = packageDeclaring(1, "wrong-type");
    const result = await discoverAndLoadExtensions([dir], dir, tempDir());
    expect(result.extensions).toEqual([]);
    expect(result.errors[0]?.error).toContain("invalid sypi.extensionApi declaration");
  });

  it("refuses an unreadable owning manifest", async () => {
    const dir = join(tempDir(), "pkg");
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), "not json");
    writeFileSync(
      join(dir, "index.ts"),
      'export default function (pi) { pi.registerCommand("bad-manifest", {}); }\n',
    );
    const result = await discoverAndLoadExtensions([dir], dir, tempDir());
    expect(result.extensions).toEqual([]);
    expect(result.errors[0]?.error).toContain("invalid sypi.extensionApi declaration");
  });

  it("does not inherit a declaration past the owning package", async () => {
    const parent = tempDir();
    writeFileSync(
      join(parent, "package.json"),
      JSON.stringify({
        sypi: { extensionApi: `>=${EXTENSION_API_VERSION}`, extensions: ["index.ts"] },
      }),
    );
    const child = join(parent, "child");
    mkdirSync(child);
    writeFileSync(
      join(child, "package.json"),
      JSON.stringify({ sypi: { extensions: ["index.ts"] } }),
    );
    writeFileSync(
      join(child, "index.ts"),
      'export default function (pi) { pi.registerCommand("child", {}); }\n',
    );
    const result = await discoverAndLoadExtensions([child], child, tempDir());
    expect(result.extensions).toEqual([]);
    expect(result.errors[0]?.error).toContain("invalid sypi.extensionApi declaration");
  });
});

describe("the two range implementations", () => {
  // The load path cannot import the shared core, so the grammar is written
  // twice. Drift between them would refuse extensions core says are fine.
  const RANGES = [
    "0.1",
    "0.2",
    ">=0.1",
    ">=0.2",
    ">0.1",
    "<=0.1",
    "<1.0",
    ">=0.1 <2.0",
    ">=0.2 <2.0",
    "0.1000000",
    "<0.1000000",
    "<0.999999999999999999999999999999999999",
    "0.1.0",
    "~0.1",
    "roughly 0.1ish",
  ];

  it.each(RANGES)("agrees on %j", async (range) => {
    const dir = packageDeclaring(range, "agreement");
    const result = await discoverAndLoadExtensions([dir], dir, tempDir());
    const loaded = result.errors.length === 0 && result.extensions.length === 1;
    expect(loaded).toBe(satisfiesExtensionApi(EXTENSION_API_VERSION, range));
  });
});

describe("an optional extension installed by path", () => {
  it.each(
    index.extensions.filter((entry) => entry.source.kind === "bundled").map((entry) => entry.name),
  )("loads %s from where it lives, with no entry in the product manifest", async (name) => {
    const entry = index.extensions.find((candidate) => candidate.name === name);
    const dir = join(ROOT, entry?.source.path ?? "");
    const result = await discoverAndLoadExtensions([dir], ROOT, tempDir());
    expect(result.errors).toEqual([]);
    expect(result.extensions).toHaveLength(1);
  });

  it.each(PUBLIC_OPTIONAL_COMMANDS)(
    "registers public /%s after optional package %s loads",
    async (command, _packageName) => {
      // The registry records where each optional command's package lives; the
      // index catalogs installable copies rather than checkout-relative paths.
      const registry = loadRegistry(ROOT);
      const entry = registry.commands.find((candidate) => candidate.name === command);
      expect(entry, `${command} has no registry entry`).toBeDefined();
      if (entry === undefined) return;
      const dir = join(ROOT, entry.surface);
      const result = await discoverAndLoadExtensions([dir], ROOT, tempDir());
      expect(result.errors).toEqual([]);
      const registered = result.extensions.flatMap((extension) => [...extension.commands.keys()]);
      expect(registered).toContain(command);
    },
  );
});

const EXPECTED_COMMAND_COUNT = 16;
const EXPECTED_TOOL_COUNT = 11;

describe("absorbed core ownership", () => {
  it("keeps context-fill policy only in package core", () => {
    expect(existsSync(join(ROOT, "core/context-fill.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/context-fill.ts"))).toBe(true);
    expect(contextFillPercent({ tokens: 50, contextWindow: 100, percent: null })).toBe(50);
  });

  it("keeps gate discovery only in package core", () => {
    expect(existsSync(join(ROOT, "core/gate.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/gate.ts"))).toBe(true);
    expect(discoverGate(ROOT).commands[0]?.label).toBe("npm run check");
  });

  it("keeps session usage only in package core", () => {
    expect(existsSync(join(ROOT, "core/session-usage.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/session-usage.ts"))).toBe(true);
  });

  it("keeps tool-card rendering only in package core", () => {
    expect(existsSync(join(ROOT, "core/toolcard.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tui/tool-card.ts"))).toBe(true);
    expect(existsSync(join(ROOT, "packages/tui/test/vitest/toolcard.test.ts"))).toBe(false);
  });

  it("keeps subagent authentication policy only in package core", () => {
    expect(existsSync(join(ROOT, "core/subagents/auth.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/subagent-auth-policy.ts"))).toBe(
      true,
    );
  });

  it("keeps motion policy only in package core", () => {
    expect(existsSync(join(ROOT, "core/tui/motion.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tui/motion.ts"))).toBe(true);
  });

  it("keeps Escape policy only in package core", () => {
    expect(existsSync(join(ROOT, "core/tui/escape.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tui/escape.ts"))).toBe(true);
  });

  it("keeps tabs only in package core", () => {
    expect(existsSync(join(ROOT, "core/tui/tabs.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tui/tabs.ts"))).toBe(true);
  });

  it("keeps transcript density policy only in package core", () => {
    expect(existsSync(join(ROOT, "core/tui/density.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tui/density.ts"))).toBe(true);
  });

  it("keeps legend policy only in package core", () => {
    expect(existsSync(join(ROOT, "core/tui/legend.ts"))).toBe(false);
    expect(
      existsSync(join(ROOT, "packages/coding-agent/src/core/tui/list-surface-legend.ts")),
    ).toBe(true);
  });

  it("keeps list-surface input binding only in package core", () => {
    expect(existsSync(join(ROOT, "core/tui/event.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tui/list-surface-event.ts"))).toBe(
      true,
    );
  });

  it("keeps list-surface focus ownership only in package core", () => {
    expect(existsSync(join(ROOT, "core/tui/focus.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tui/list-surface-focus.ts"))).toBe(
      true,
    );
  });

  it("keeps list-surface input routing only in package core", () => {
    expect(existsSync(join(ROOT, "core/tui/shell/router.ts"))).toBe(false);
    expect(
      existsSync(join(ROOT, "packages/coding-agent/src/core/tui/list-surface-router.ts")),
    ).toBe(true);
  });

  it("keeps rtk command policy only in package core", () => {
    expect(existsSync(join(ROOT, "core/rtk.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/rtk.ts"))).toBe(true);
  });

  it("keeps the key-value pane only in package core", () => {
    expect(existsSync(join(ROOT, "core/tui/keyvalue.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tui/key-value.ts"))).toBe(true);
  });

  it("keeps the models.dev index only in package core", () => {
    expect(existsSync(join(ROOT, "core/models-dev.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/models-dev.ts"))).toBe(true);
  });

  it("keeps provider model discovery only in package core", () => {
    expect(existsSync(join(ROOT, "core/provider-discovery.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/provider-discovery.ts"))).toBe(
      true,
    );
  });

  it("keeps model catalog resolution only in package core", () => {
    expect(existsSync(join(ROOT, "core/catalog.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/catalog.ts"))).toBe(true);
  });

  it("keeps SQLite runtime ownership only in package core", () => {
    expect(existsSync(join(ROOT, "core/sqlite.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/sqlite.ts"))).toBe(true);
  });

  it("keeps OS credential storage only in package core", () => {
    expect(existsSync(join(ROOT, "core/credentials.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/credentials.ts"))).toBe(true);
  });

  it("keeps profile config coercion only in package core", () => {
    expect(existsSync(join(ROOT, "core/profile-config.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/profile-config.ts"))).toBe(true);
  });

  it("keeps profile registry tail fields only in package core", () => {
    expect(existsSync(join(ROOT, "core/profile-registry-tail.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/profile-registry-tail.ts"))).toBe(
      true,
    );
  });

  it("keeps the profile field registry only in package core", () => {
    expect(existsSync(join(ROOT, "core/profile-registry.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/profile-registry.ts"))).toBe(true);
  });

  it("keeps the profile document schema only in package core", () => {
    expect(existsSync(join(ROOT, "core/profile-schema.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/profile-schema.ts"))).toBe(true);
  });

  it("keeps the profile field catalog only in package core", () => {
    expect(existsSync(join(ROOT, "core/profile-catalog.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/profile-catalog.ts"))).toBe(true);
  });

  it("keeps structured report state and workspace only in the product package", () => {
    expect(existsSync(join(ROOT, "extensions/sypi-report/model.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "extensions/sypi-report/workspace.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/report-model.ts"))).toBe(true);
    expect(
      existsSync(
        join(ROOT, "packages/coding-agent/src/modes/interactive/components/report-workspace.ts"),
      ),
    ).toBe(true);
    expect(
      isStructuredReportRecord({
        version: 2,
        id: "report-1",
        createdAt: 1,
        kind: "bug",
        title: "input stops",
        observed: "input is ignored",
        expected: "input is accepted",
        steps: "open the workspace",
        impact: "blocked",
      }),
    ).toBe(true);
  });

  it("refuses retired board compatibility facades", () => {
    expect(existsSync(join(ROOT, "core/board.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "core/picker.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "core/tui/board.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tui/overlay.ts"))).toBe(true);
  });
});

describe("the bundled core tier", () => {
  const coreTierDir = join(ROOT, "packages/extensions/core");
  const registry = loadRegistry(ROOT);
  const kitNames = readdirSync(coreTierDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();

  it.each([
    ["sypi-budget", "core"],
    ["sypi-plumber", "optional"],
    ["sypi-survey", "optional"],
  ] as const)("routes %s only through its package owner", (domain, tier) => {
    expect(existsSync(join(ROOT, "extensions", domain))).toBe(false);
    expect(existsSync(join(ROOT, "packages/extensions", tier, domain))).toBe(true);
  });

  it("refuses the retired built-in card override carrier", () => {
    expect(existsSync(join(ROOT, "extensions/sypi-tools"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tui/built-in-tool-card.ts"))).toBe(
      true,
    );
  });

  it("loads the declared feature surface with its live command and tool totals", async () => {
    const result = await discoverAndLoadExtensions(
      kitNames.map((name) => join(coreTierDir, name)),
      ROOT,
      tempDir(),
    );
    expect(result.errors).toEqual([]);
    const commandTotal = result.extensions.reduce((sum, ext) => sum + ext.commands.size, 0);
    const toolTotal = result.extensions.reduce((sum, ext) => sum + ext.tools.size, 0);
    expect(toolTotal).toBe(EXPECTED_TOOL_COUNT);
    expect(commandTotal).toBe(EXPECTED_COMMAND_COUNT);
    const registeredCommands = result.extensions
      .flatMap((extension) => [...extension.commands.keys()])
      .toSorted();
    // The core tier IS the set: every registry command whose package the tier
    // stages must be covered by loading the tier (the legacy kit was the
    // subset; the tier now is the whole bundled set).
    const declaredCommands = [
      ...registry.commands
        .filter(
          (command) =>
            command.surface.startsWith("packages/extensions/core/") &&
            kitNames.includes(command.surface.split("/").at(-1) ?? "") &&
            command.kind !== "rejected",
        )
        .map((command) => command.name),
      // The tier ships sypi-checkpoint, whose /review overrides the builtin
      // fallback; the registry attributes the command to the builtin it folds
      // into, so the loaded surface carries it instead.
      "review",
    ].toSorted();
    expect(registeredCommands).toEqual(declaredCommands);
  }, 120_000);
});
