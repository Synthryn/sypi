/**
 * The core/optional boundary and the extension-API range refusal, asserted
 * against the shipped manifest rather than described in prose.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { discoverAndLoadExtensions } from "@synthryn/sypi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { EXTENSION_API_VERSION, satisfiesRange } from "../core/spec.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

interface PiManifest {
  extensionApi?: unknown;
  extensions?: unknown;
}

function readPi(path: string): PiManifest {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  const pi = (parsed as { pi?: unknown }).pi;
  return typeof pi === "object" && pi !== null ? (pi as PiManifest) : {};
}

const productPi = readPi(join(ROOT, "package.json"));
const shipped: string[] = Array.isArray(productPi.extensions)
  ? productPi.extensions.filter((entry): entry is string => typeof entry === "string")
  : [];

interface IndexEntry {
  name: string;
  extension: string;
  extensionApi: string;
  source: { kind: string; path?: string; spec?: string };
}

const index = JSON.parse(readFileSync(join(ROOT, "extensions/sypi-ext/index.json"), "utf8")) as {
  version: number;
  extensions: IndexEntry[];
};

const temporary: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-boundary-"));
  temporary.push(dir);
  return dir;
}

/** A package on disk declaring `range`, whose one extension records that it ran. */
function packageDeclaring(range: string | undefined, marker: string): string {
  const dir = join(tempDir(), "pkg");
  mkdirSync(dir, { recursive: true });
  const pi: PiManifest = { extensions: ["index.ts"] };
  if (range !== undefined) pi.extensionApi = range;
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: basename(dir), pi }));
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

describe("the shipped default set", () => {
  it("declares the extension-api range every bundled extension inherits", () => {
    expect(typeof productPi.extensionApi).toBe("string");
  });

  it("ships the installer, without which nothing is installable by choice", () => {
    expect(shipped).toContain("extensions/sypi-ext/index.ts");
  });

  it("ships nothing the index offers as optional", () => {
    const optional = index.extensions.map((entry) => entry.extension);
    const shippedNames = shipped.map((path) => basename(dirname(path)));
    expect(optional.filter((name) => shippedNames.includes(name))).toEqual([]);
  });
});

describe("the extension index", () => {
  it("points every bundled entry at a directory that declares its own range", () => {
    for (const entry of index.extensions) {
      expect(entry.source.kind).toBe("bundled");
      const path = entry.source.path;
      expect(path).toBeDefined();
      const declared = readPi(join(ROOT, path ?? "", "package.json")).extensionApi;
      expect(declared, `${entry.name} declares no range`).toBe(entry.extensionApi);
    }
  });

  it("names each entry's own directory", () => {
    for (const entry of index.extensions) {
      expect(basename(entry.source.path ?? "")).toBe(entry.extension);
    }
  });
});

describe("the extension-api range gate", () => {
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
  });

  it("loads a package that predates the field, which could not have declared one", async () => {
    const dir = packageDeclaring(undefined, "undeclared");
    const result = await discoverAndLoadExtensions([dir], dir, tempDir());
    expect(result.errors).toEqual([]);
    expect(result.extensions).toHaveLength(1);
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
    "0.1.0",
    "~0.1",
    "roughly 0.1ish",
  ];

  it.each(RANGES)("agrees on %j", async (range) => {
    const dir = packageDeclaring(range, "agreement");
    const result = await discoverAndLoadExtensions([dir], dir, tempDir());
    const loaded = result.errors.length === 0 && result.extensions.length === 1;
    expect(loaded).toBe(satisfiesRange(EXTENSION_API_VERSION, range));
  });
});

describe("an optional extension installed by path", () => {
  it.each(index.extensions.map((entry) => entry.name))(
    "loads %s from where it lives, with no entry in the product manifest",
    async (name) => {
      const entry = index.extensions.find((candidate) => candidate.name === name);
      const dir = join(ROOT, entry?.source.path ?? "");
      const result = await discoverAndLoadExtensions([dir], ROOT, tempDir());
      expect(result.errors).toEqual([]);
      expect(result.extensions).toHaveLength(1);
    },
  );
});
