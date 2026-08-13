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
  "site/docs/extend/extension-examples/custom-provider-anthropic/package.json",
  "site/docs/extend/extension-examples/custom-provider-gitlab-duo/package.json",
  "site/docs/extend/extension-examples/sandbox/package.json",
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

const DOCUMENTATION_EXAMPLE_SOURCE_DIRECTORIES = new Set([
  join(ROOT, "site/docs/build/sdk-examples"),
  join(ROOT, "site/docs/extend/extension-examples"),
]);

const BUNDLED_EXTENSION_API_RANGE = ">=0.4 <0.5";
const NEXT_EXTENSION_API_REVISION = "0.5";

/**
 * Optional commands the documentation may name. Each pair is a proof
 * obligation: the suite below loads the owning package and fails unless the
 * command registers, so a name reaches the docs only with a working route.
 */
const PUBLIC_OPTIONAL_COMMANDS = [
  ["ast-edit", "ast-edit"],
  ["atlassian", "atlassian"],
  ["budget", "budget"],
  ["caffeinate", "caffeinate"],
  ["cd", "cd"],
  ["context", "context"],
  ["discovery", "discovery"],
  ["goal", "goal"],
  ["git", "lazygit"],
  ["mcp", "mcp"],
  ["md", "view"],
  ["memory", "memory"],
  ["mysql", "mysql"],
  ["plan", "plan"],
  ["prompt", "scheduler"],
  ["refine", "refine"],
  ["remote", "remote"],
  ["skills", "skills"],
  ["slop", "slop"],
  ["tasks", "tasks"],
  ["tokens", "context"],
  ["history", "checkpoint"],
  ["undo", "checkpoint"],
] as const;

function markdownFiles(dir: string): string[] {
  if (DOCUMENTATION_EXAMPLE_SOURCE_DIRECTORIES.has(dir)) return [];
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

function slashReferenceNames(section: "Every command" | "Aliases"): string[] {
  const source = readFileSync(join(ROOT, "site/docs/reference/slash-commands.md"), "utf8");
  const heading = `## ${section}`;
  const start = source.indexOf(heading);
  if (start < 0) return [];
  const next = source.indexOf("\n## ", start + heading.length);
  const body = source.slice(start, next < 0 ? undefined : next);
  const names: string[] = [];
  for (const match of body.matchAll(/^\| `\/([a-z][a-z0-9-]*)\b/gmu)) {
    const name = match[1];
    if (name !== undefined) names.push(name);
  }
  return names.toSorted();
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
    `export default function (api) { api.registerCommand("${marker}", {}); }\n`,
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

  it("documents every registered slash command and alias", () => {
    const commands = registry.commands
      .filter((command) => command.kind === "command")
      .map((command) => command.name)
      .toSorted();
    const aliases = registry.commands
      .filter((command) => command.kind === "alias")
      .map((command) => command.name)
      .toSorted();
    const reference = readFileSync(join(ROOT, "site/docs/reference/slash-commands.md"), "utf8");

    expect(slashReferenceNames("Every command")).toEqual(commands);
    expect(slashReferenceNames("Aliases")).toEqual(aliases);
    expect(reference).toContain(
      `SyPi registers ${commands.length} commands and ${aliases.length} aliases.`,
    );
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
        extensionApi: ">=0.4 <0.5",
        extensions: ["./index.ts"],
      });
    }
  });
});

describe("the extension index", () => {
  it("keeps every materialized bundled manifest aligned with its index range", () => {
    for (const entry of index.extensions) {
      if (entry.source.kind !== "bundled") continue;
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
      if (entry.name === "remote") continue;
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

  it("keeps the remote entry on the active API range", () => {
    const remote = index.extensions.find((entry) => entry.name === "remote");
    expect(remote).toBeDefined();
    if (remote === undefined) return;
    expect(remote.extensionApi).toBe(BUNDLED_EXTENSION_API_RANGE);
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, remote.extensionApi)).toBe(true);
    expect(satisfiesExtensionApi(NEXT_EXTENSION_API_REVISION, remote.extensionApi)).toBe(false);
  });

  it("names each entry's own directory", () => {
    for (const entry of index.extensions) {
      if (entry.source.kind !== "bundled") continue;
      expect(basename(entry.source.path ?? "")).toBe(entry.extension);
    }
  });

  it("keeps remote entries out of checkout loading", () => {
    const swagger = index.extensions.find((entry) => entry.name === "swagger");
    expect(swagger).toBeDefined();
    if (swagger === undefined) return;
    expect(swagger.source.kind).toBe("remote");
    expect(swagger.source.path).toBeUndefined();
    expect(swagger.source.spec).toBe("npm:@synthryn/sypi-swagger@0.5.0");
  });
});

describe("the extension-api range gate", () => {
  it("exports the active version from the stable package SDK", () => {
    expect(EXTENSION_API_VERSION).toBe("0.4");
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
export default function (api) {
  api.registerCommand("sdk-version", { description: EXTENSION_API_VERSION, handler: async () => {} });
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
      'export default function (api) { api.registerCommand("undeclared", {}); }\n',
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
      'export default function (api) { api.registerCommand("bad-manifest", {}); }\n',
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
      'export default function (api) { api.registerCommand("child", {}); }\n',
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

const EXPECTED_COMMAND_COUNT = 17;
const EXPECTED_TOOL_COUNT = 11;

describe("absorbed core ownership", () => {
  // Absorption moved every module out of the root `core/` and `extensions/`
  // trees into a package. Either tree reappearing means a second copy of code
  // a package already owns, and the root build would prefer it.
  it("keeps no root core or extensions tree beside the packages", () => {
    expect(existsSync(join(ROOT, "core"))).toBe(false);
    expect(existsSync(join(ROOT, "extensions"))).toBe(false);
  });

  it("resolves context-fill policy through the package", () => {
    expect(contextFillPercent({ tokens: 50, contextWindow: 100, percent: null })).toBe(50);
  });

  it("resolves gate discovery through the package", () => {
    expect(discoverGate(ROOT).commands[0]?.label).toBe("npm run check");
  });

  it("resolves structured report state through the package", () => {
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
    expect(existsSync(join(ROOT, "packages/extensions", tier, domain))).toBe(true);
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
    const declaredCommands = registry.commands
      .filter(
        (command) =>
          command.surface.startsWith("packages/extensions/core/") &&
          kitNames.includes(command.surface.split("/").at(-1) ?? "") &&
          command.kind !== "rejected",
      )
      .map((command) => command.name)
      .toSorted();
    expect(registeredCommands).toEqual(declaredCommands);
  }, 120_000);
});
