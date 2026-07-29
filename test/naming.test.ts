/**
 * Naming gate (L2). The scan itself runs as its own step in `npm run check`;
 * these assertions cover the parts a clean tree cannot prove — that a planted
 * violation actually fails, that a permit is surface-scoped rather than global,
 * and that the boundary rule does not fire inside a longer name.
 */
import { describe, expect, it } from "vitest";
import {
  deadPermits,
  inScope,
  loadRegistry,
  manifestIdentity,
  parseRegistry,
  RegistryError,
  scanText,
  surfacePattern,
  tokenPattern,
} from "../tooling/naming/scan.ts";

const ROOT = process.cwd();

const FIXTURE = parseRegistry(
  JSON.stringify({
    withheld: [
      { name: "example", reason: "stands in for a real entry", match: ["nowhere-tool"] },
      { name: "two-word", reason: "matched across whitespace", match: ["some other tool"] },
    ],
    permitted: [
      {
        name: "example-carveout",
        category: "integration-target",
        reason: "the extension that integrates with it names it",
        match: ["nowhere-tool"],
        surfaces: ["extensions/sypi-example/**"],
      },
    ],
  }),
);

describe("naming registry", () => {
  it("parses the shipped registry and holds both rosters", () => {
    const registry = loadRegistry(ROOT);
    expect(registry.withheld.length).toBeGreaterThan(0);
    expect(registry.permitted.length).toBeGreaterThan(0);
    for (const entry of registry.permitted) {
      expect(entry.category, `${entry.name} needs a category`).not.toBe("");
      expect(entry.reason, `${entry.name} needs a stated reason`).not.toBe("");
    }
  });

  it("only lets a non-dependency permit span every surface while it is marked temporary", () => {
    // A blanket glob is correct for a declared dependency and nowhere else. Any
    // other category claiming one is a name the codebase has not finished
    // renaming, so the entry has to say when it lapses.
    for (const entry of loadRegistry(ROOT).permitted) {
      if (entry.category === "dependency" || !entry.surfaces.includes("**")) continue;
      expect(entry.reason, `${entry.name} spans every surface without an expiry`).toContain(
        "EXPIRES:",
      );
    }
  });

  it("rejects a malformed roster instead of scanning against nothing", () => {
    expect(() => parseRegistry("{}")).toThrow(RegistryError);
    expect(() => parseRegistry(`{"withheld":[{"name":"x"}],"permitted":[]}`)).toThrow(
      RegistryError,
    );
  });
});

describe("naming scan", () => {
  it("fails on a planted violation", () => {
    const { findings } = scanText(FIXTURE, "core/example.ts", `// built like nowhere-tool does\n`);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.token).toBe("nowhere-tool");
    expect(findings[0]?.line).toBe(1);
  });

  it("suppresses the same name only on its permitted surface", () => {
    const text = "const source = 'nowhere-tool';\n";
    expect(scanText(FIXTURE, "extensions/sypi-example/index.ts", text).findings).toEqual([]);
    expect(scanText(FIXTURE, "extensions/sypi-other/index.ts", text).findings).toHaveLength(1);
  });

  it("matches on identifier boundaries, not substrings", () => {
    // The trap this gate exists to avoid: the host package name is a suffix of
    // this project's own package name, and a substring scan flags every import.
    expect(tokenPattern("pi-coding-agent").test("@synthryn/sypi-coding-agent")).toBe(false);
    expect(tokenPattern("pi-coding-agent").test("@example/pi-coding-agent")).toBe(true);
    expect(tokenPattern("nowhere-tool").test("a nowhere-toolkit")).toBe(false);
  });

  it("does not read a short token out of this project's own name", () => {
    // The host API identifier is short enough that a careless rule would fire
    // on every mention of this project. A dot is not an identifier character,
    // so the state path still matches.
    const host = tokenPattern("pi");
    expect(host.test("sypi")).toBe(false);
    expect(host.test("@synthryn/sypi-tui")).toBe(false);
    expect(host.test("copies")).toBe(false);
    expect(host.test("~/.pi/agent/sypi")).toBe(true);
    expect(host.test("registerMemory(h.pi, ctx)")).toBe(true);
  });

  it("matches a two-word name across any run of whitespace", () => {
    const { findings } = scanText(FIXTURE, "core/x.ts", "reuses some   other tool credentials");
    expect(findings.map((f) => f.token)).toEqual(["some other tool"]);
  });

  it("reports a permit that covers nothing", () => {
    const { used } = scanText(FIXTURE, "core/example.ts", "nowhere-tool");
    expect(deadPermits(FIXTURE, used)).toEqual([
      `example-carveout: "nowhere-tool" on "extensions/sypi-example/**" covers nothing`,
    ]);
  });

  it("finds nothing to suppress when no withheld token appears", () => {
    const { findings, used } = scanText(FIXTURE, "core/example.ts", "a line with no names in it");
    expect(findings).toEqual([]);
    expect(used.size).toBe(0);
  });
});

describe("naming scope", () => {
  it("covers shipped source, published docs, and config", () => {
    for (const file of [
      "core/paths.ts",
      "extensions/sypi-ask/index.ts",
      "extensions/sypi-ask/README.md",
      "site/docs/index.md",
      "docs/naming-carveouts.md",
      "package.json",
      "profile.schema.json",
      "LICENSE",
      "THIRD-PARTY-NOTICES",
    ]) {
      expect(inScope(file), `${file} must be scanned`).toBe(true);
    }
  });

  it("covers shipped prompt text even inside the inherited tree", () => {
    expect(inScope("packages/coding-agent/src/core/system-prompt.ts")).toBe(true);
  });

  it("covers a published manifest even inside the inherited tree", () => {
    expect(inScope("packages/coding-agent/package.json")).toBe(true);
    expect(inScope("packages/storage/sqlite-node/package.json")).toBe(true);
  });

  it("skips the inherited tree, tests, benchmarks, and the rosters themselves", () => {
    for (const file of [
      "packages/coding-agent/src/index.ts",
      "test/bench/isolated-harness/harnesses.json",
      "test/glyphs.test.ts",
      "extensions/sypi-ask/test.ts",
      "tooling/naming/registry.json",
      ".gitignore",
      "package-lock.json",
    ]) {
      expect(inScope(file), `${file} must not be scanned`).toBe(false);
    }
  });

  it("refuses a blanket permit on shipped prompt text, against the live rosters", () => {
    // The sentence the system prompt shipped on every request before it was
    // rewritten. The identifier carve-out spans every surface, so this finding
    // exists only because a blanket permit does not reach a prompt surface.
    const shipped = "an expert coding assistant operating inside pi, a coding agent harness";
    const registry = loadRegistry(ROOT);
    const prompt = scanText(registry, "packages/coding-agent/src/core/system-prompt.ts", shipped);
    expect(prompt.findings.map((f) => f.entry)).toContain("fork-source");
    // Ordinary inherited source keeps the carve-out: the identifier is still
    // what the API object is called at every call site.
    const source = scanText(registry, "packages/coding-agent/src/core/skills.ts", shipped);
    expect(source.findings).toEqual([]);
  });

  it("refuses a blanket permit on a shipped binary name, against the live rosters", () => {
    // The `bin` key the coding-agent manifest declared before it was renamed:
    // literally the command a user types. The identifier carve-out spans every
    // surface, so this finding exists only because a blanket permit does not
    // reach a manifest.
    const registry = loadRegistry(ROOT);
    const shipped = `{\n\t"bin": {\n\t\t"pi": "dist/cli.js"\n\t}\n}\n`;
    const found = scanText(
      registry,
      "packages/coding-agent/package.json",
      manifestIdentity(shipped),
    );
    expect(found.findings.map((f) => f.entry)).toContain("fork-source");
    expect(found.findings.map((f) => f.line)).toEqual([3]);
  });

  it("reads a manifest's identity fields and leaves its attribution alone", () => {
    const manifest = [
      `{`,
      `\t"name": "@synthryn/sypi-coding-agent",`,
      `\t"bin": {`,
      `\t\t"sypi": "dist/cli.js"`,
      `\t},`,
      `\t"scripts": {`,
      `\t\t"build": "bun build --compile --outfile dist/sypi"`,
      `\t},`,
      `\t"author": "Some Upstream Author",`,
      `\t"repository": "git+https://github.com/nowhere-tool/nowhere-tool.git"`,
      `}`,
    ].join("\n");
    const identity = manifestIdentity(manifest);
    expect(identity.split("\n")).toHaveLength(manifest.split("\n").length);
    expect(identity).toContain("dist/sypi");
    expect(identity).not.toContain("Some Upstream Author");
    expect(scanText(FIXTURE, "packages/x/package.json", identity).findings).toEqual([]);
  });

  it("returns a manifest whole when it has no top-level fields to project", () => {
    // Minified or not an object: over-reporting is the safe direction here.
    expect(manifestIdentity(`{"bin":{"nowhere-tool":"x"}}`)).toBe(`{"bin":{"nowhere-tool":"x"}}`);
    expect(manifestIdentity("[]")).toBe("[]");
  });

  it("counts braces outside string literals only", () => {
    // A build command containing a brace must not shift the field boundary and
    // leak the next field into the projection.
    const manifest = [
      `{`,
      `\t"scripts": {`,
      `\t\t"build": "sh -c '{ echo hi; }'"`,
      `\t},`,
      `\t"author": "nowhere-tool"`,
      `}`,
    ].join("\n");
    expect(manifestIdentity(manifest)).not.toContain("nowhere-tool");
  });

  it("globs segments and separators the way the registry assumes", () => {
    expect(surfacePattern("extensions/sypi-x/**").test("extensions/sypi-x/a/b.ts")).toBe(true);
    expect(surfacePattern("extensions/sypi-x/**").test("extensions/sypi-x/index.ts")).toBe(true);
    expect(surfacePattern("extensions/sypi-x/**").test("extensions/sypi-xy/index.ts")).toBe(false);
    expect(surfacePattern("extensions/sypi-x/*.json").test("extensions/sypi-x/a/b.json")).toBe(
      false,
    );
  });
});
