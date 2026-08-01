/**
 * naming scan — the mechanical floor under L2. Reads the two rosters in
 * `registry.json`, walks the tracked user-facing surfaces, and fails on any
 * withheld name that no permitted entry covers for that path.
 *
 * Matching is literal and boundary-aware, never substring — a withheld token
 * that is a suffix of this project's own package name must not fire on every
 * import. Paraphrase is out of reach here: the gate is a floor, review still
 * carries the law.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REGISTRY = "tooling/naming/registry.json";

/**
 * Inherited source is outside our rules until it is deliberately absorbed —
 * the same boundary the linter, the formatter, and the glyph policy draw.
 */
const INHERITED = "packages/";

/** A package manifest whose identity fields reach an installer or registry. */
const MANIFEST = /^(?:package\.json|(?:extensions|packages)\/(?:[^/]+\/)*package\.json)$/u;

const SYSTEM_PROMPT = /^packages\/coding-agent\/src\/core\/system-prompt\.ts$/u;

/** Authored package surfaces that can print, prompt, hint, or document product identity. */
const PACKAGE_USER_SURFACE =
  /^packages\/(?:[^/]+\/)*(?:src\/.*\.(?:ts|tsx|mjs|js|json)|README\.md|docs\/.*\.md)$/u;

/** Legacy product identity that must not survive on a shipped package surface. */
const LEGACY_PACKAGE_IDENTITY =
  /\bPI_[A-Z0-9_]+\b|@earendil-works\/pi-|@mariozechner\/pi-|\bpi\s+-ne\b|This allows pi to load|pi\.dev\/install\.sh|Pi Coding Agent|raw\.githubusercontent\.com\/earendil-works\/pi\//u;

/**
 * Top-level manifest fields that ship this project's identity: `name` is what
 * a user installs, `bin` is the command they type, `scripts` is what the build
 * emits under those names, and `description`/`keywords` are the prose the
 * registry shows beside them.
 *
 * Attribution fields are deliberately absent. `author` and `repository` name
 * whose work the inherited tree is and where it came from (L1), which is the
 * opposite job from declaring whose product this is — holding them to this
 * gate would read a credit as a claim.
 */
const MANIFEST_IDENTITY_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "bin",
  "scripts",
  "description",
  "keywords",
]);

/**
 * Blank every manifest line outside {@link MANIFEST_IDENTITY_FIELDS}, keeping
 * line numbering intact so a finding still points at the real line. Depth is
 * counted outside string literals, so a brace inside a build command does not
 * shift it. A manifest with no top-level keys to find — minified, or not an
 * object — is returned whole: over-reporting is the safe direction for a gate.
 */
export function manifestIdentity(raw: string): string {
  const lines = raw.split("\n");
  const kept: string[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let field: string | undefined;
  let sawField = false;
  for (const line of lines) {
    if (depth === 1 && !inString) {
      const key = /^\s*"([^"]*)"\s*:/u.exec(line)?.[1];
      if (key !== undefined) {
        field = key;
        sawField = true;
      }
    }
    kept.push(depth >= 1 && field !== undefined && MANIFEST_IDENTITY_FIELDS.has(field) ? line : "");
    for (const ch of line) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = inString;
      else if (ch === '"') inString = !inString;
      else if (!inString && (ch === "{" || ch === "[")) depth += 1;
      else if (!inString && (ch === "}" || ch === "]")) depth -= 1;
    }
    escaped = false;
  }
  return sawField ? kept.join("\n") : raw;
}

/**
 * Files inside the inherited tree whose output we ship. The system prompt is
 * what the model is told this product is, so it is a user-facing surface no
 * matter who authored the file that composes it. A package manifest declares
 * the package a user installs and the command they type, which is the same
 * surface with no prose around it to soften it — only its identity fields are
 * read (see {@link manifestIdentity}). The exemption above is for inherited
 * source held to upstream's style; it is not a licence to ship a withheld
 * project's identity.
 *
 * A blanket `**` permit does not reach these files. Such a permit marks an
 * unfinished rename of a code identifier (see the registry's host-platform
 * entries); neither a prompt sentence nor a `bin` key is a call site, so a
 * carve-out here has to name the surface deliberately.
 */
const INHERITED_BUT_SHIPPED: readonly RegExp[] = [SYSTEM_PROMPT, MANIFEST, PACKAGE_USER_SURFACE];

export function inheritedButShipped(file: string): boolean {
  return INHERITED_BUT_SHIPPED.some((pattern) => pattern.test(file));
}

/**
 * Package source remains inherited, but lines carrying legacy product identity
 * are shipped behavior. Keep line count stable so findings point at source.
 */
export function shippedSurfaceText(file: string, raw: string): string {
  if (MANIFEST.test(file)) return manifestIdentity(raw);
  if (SYSTEM_PROMPT.test(file) || !PACKAGE_USER_SURFACE.test(file)) return raw;
  return raw
    .split("\n")
    .map((line) => (LEGACY_PACKAGE_IDENTITY.test(line) ? line : ""))
    .join("\n");
}

/**
 * Paths excluded with the reason each one is not a user-facing surface. Kept
 * here rather than in the registry: widening scope has to show up as a code
 * diff, not as an edit to the one file the scan cannot see.
 */
const OUT_OF_SCOPE: ReadonlyArray<readonly [string, string]> = [
  [INHERITED, "inherited tree, absorbed deliberately or not at all"],
  ["test/", "tests and benchmarks are measurement, not a surface a user sees"],
  ["tooling/", "build and gate tooling runs on a maintainer's machine and ships to nobody"],
  ["package-lock.json", "generated resolution graph, not authored surface"],
  [".gitignore", "carries the hostile-path roster as data (L3)"],
  [".dockerignore", "inherits the same hostile-path roster"],
  [REGISTRY, "the rosters themselves, exempt as data (L2)"],
];

/**
 * A per-extension `test.ts` sits beside shipped source but is still a test, and
 * so is any `*.test.ts` colocated with the module it covers.
 */
const TEST_FILE = /(?:^|\/|\.)test\.ts$/u;

/** Authored surfaces only; anything else tracked is a fixture or a binary. */
const IN_SCOPE_SUFFIX = [
  ".ts",
  ".tsx",
  ".mjs",
  ".js",
  ".md",
  ".json",
  ".yml",
  ".yaml",
  ".toml",
  ".sh",
  ".py",
  "LICENSE",
  "THIRD-PARTY-NOTICES",
  "Dockerfile",
];

export interface WithheldEntry {
  readonly name: string;
  readonly reason: string;
  readonly match: readonly string[];
}

export const PERMITTED_CATEGORIES = [
  "legal-notice",
  "wire-literal",
  "dependency",
  "integration-target",
  "host-platform",
] as const;

export type PermittedCategory = (typeof PERMITTED_CATEGORIES)[number];

export interface PermittedEntry {
  readonly name: string;
  readonly category: PermittedCategory;
  readonly reason: string;
  readonly match: readonly string[];
  readonly surfaces: readonly string[];
  readonly generated?: string;
}

export interface Registry {
  readonly withheld: readonly WithheldEntry[];
  readonly permitted: readonly PermittedEntry[];
  readonly advisoryDebt: {
    readonly deadPermits: readonly string[];
  };
}

export interface Finding {
  readonly file: string;
  readonly line: number;
  readonly token: string;
  readonly entry: string;
  readonly reason: string;
}

export class RegistryError extends Error {
  public override readonly name = "RegistryError";
}

function requireString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new RegistryError(`${REGISTRY}: ${where} must be a non-empty string`);
  }
  return value;
}

function requireStrings(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new RegistryError(`${REGISTRY}: ${where} must be a non-empty array`);
  }
  return value.map((v, i) => requireString(v, `${where}[${i}]`));
}

function requireStringArray(value: unknown, where: string): string[] {
  if (!Array.isArray(value)) {
    throw new RegistryError(`${REGISTRY}: ${where} must be an array`);
  }
  return value.map((v, i) => requireString(v, `${where}[${i}]`));
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new RegistryError(`${REGISTRY}: ${where} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requireCategory(value: unknown, where: string): PermittedCategory {
  const category = requireString(value, where);
  if (!PERMITTED_CATEGORIES.includes(category as PermittedCategory)) {
    throw new RegistryError(
      `${REGISTRY}: ${where} must be one of ${PERMITTED_CATEGORIES.join(", ")}`,
    );
  }
  return category as PermittedCategory;
}

function validatePermittedSurfaces(
  category: PermittedCategory,
  surfaces: readonly string[],
  reason: string,
  generated: unknown,
  where: string,
): void {
  const blanket = surfaces.includes("**");
  if (category === "legal-notice") {
    const attribution = new Set(["LICENSE", "THIRD-PARTY-NOTICES"]);
    if (surfaces.some((surface) => !attribution.has(surface))) {
      throw new RegistryError(`${REGISTRY}: ${where}.surfaces must be attribution files`);
    }
  }
  if (category === "dependency") {
    if (surfaces.length !== 1 || !blanket || generated !== "dependencies") {
      throw new RegistryError(
        `${REGISTRY}: ${where} dependency entries must be generated for every surface`,
      );
    }
    return;
  }
  if (blanket && category !== "host-platform") {
    throw new RegistryError(`${REGISTRY}: ${where}.surfaces must not span every surface`);
  }
  if (blanket && !reason.includes("EXPIRES:")) {
    throw new RegistryError(`${REGISTRY}: ${where} blanket permit must carry EXPIRES:`);
  }
}

export function parseRegistry(raw: string): Registry {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new RegistryError(`${REGISTRY}: not valid JSON - ${String(cause)}`);
  }
  const root = asRecord(parsed, "root");
  const withheldRaw = root["withheld"];
  const permittedRaw = root["permitted"];
  if (!Array.isArray(withheldRaw) || !Array.isArray(permittedRaw)) {
    throw new RegistryError(`${REGISTRY}: needs a "withheld" and a "permitted" array`);
  }
  const withheld = withheldRaw.map((item, i): WithheldEntry => {
    const e = asRecord(item, `withheld[${i}]`);
    return {
      name: requireString(e["name"], `withheld[${i}].name`),
      reason: requireString(e["reason"], `withheld[${i}].reason`),
      match: requireStrings(e["match"], `withheld[${i}].match`),
    };
  });
  const permitted = permittedRaw.map((item, i): PermittedEntry => {
    const e = asRecord(item, `permitted[${i}]`);
    const generated = e["generated"];
    const base = {
      name: requireString(e["name"], `permitted[${i}].name`),
      category: requireCategory(e["category"], `permitted[${i}].category`),
      reason: requireString(e["reason"], `permitted[${i}].reason`),
      match: requireStrings(e["match"], `permitted[${i}].match`),
      surfaces: requireStrings(e["surfaces"], `permitted[${i}].surfaces`),
    };
    validatePermittedSurfaces(
      base.category,
      base.surfaces,
      base.reason,
      generated,
      `permitted[${i}]`,
    );
    return generated === undefined
      ? base
      : { ...base, generated: requireString(generated, `permitted[${i}].generated`) };
  });
  const advisoryDebtRaw = asRecord(root["advisoryDebt"], "advisoryDebt");
  return {
    withheld,
    permitted,
    advisoryDebt: {
      deadPermits: requireStringArray(advisoryDebtRaw["deadPermits"], "advisoryDebt.deadPermits"),
    },
  };
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * A token matches only where an identifier character does not run into it on
 * either side, so `some-agent` never fires inside `oursome-agent`. Spaces in a
 * token absorb any run of whitespace, so a two-word name survives a line wrap.
 */
export function tokenPattern(token: string): RegExp {
  const body = escapeRegExp(token.trim()).replace(/(?:\\?\s)+/gu, "\\s+");
  return new RegExp(`(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, "giu");
}

/** Minimal glob: `**` spans separators, `*` and `?` stay within one segment. */
export function surfacePattern(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        out += ".*";
        i += 1;
        if (glob[i + 1] === "/") i += 1;
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += escapeRegExp(ch ?? "");
    }
  }
  return new RegExp(`^${out}$`, "u");
}

export function inScope(file: string): boolean {
  if (inheritedButShipped(file)) return true;
  if (OUT_OF_SCOPE.some(([prefix]) => file === prefix || file.startsWith(prefix))) return false;
  if (TEST_FILE.test(file)) return false;
  return IN_SCOPE_SUFFIX.some((suffix) => file.endsWith(suffix));
}

interface Permit {
  readonly entry: string;
  readonly surface: string;
  readonly pattern: RegExp;
}

/** Whether a permit covers this file at all (see {@link INHERITED_BUT_SHIPPED}). */
function permitReaches(permit: Permit, file: string): boolean {
  if (!permit.pattern.test(file)) return false;
  return permit.surface !== "**" || !inheritedButShipped(file);
}

/** `entry|token|surface`, the key a used permit is recorded under. */
function permitKey(entry: string, token: string, surface: string): string {
  return `${entry}|${token.toLowerCase()}|${surface}`;
}

function permitIndex(registry: Registry): Map<string, Permit[]> {
  const index = new Map<string, Permit[]>();
  for (const entry of registry.permitted) {
    for (const token of entry.match) {
      const key = token.toLowerCase();
      const permits = index.get(key) ?? [];
      for (const surface of entry.surfaces) {
        permits.push({ entry: entry.name, surface, pattern: surfacePattern(surface) });
      }
      index.set(key, permits);
    }
  }
  return index;
}

export interface ScanResult {
  readonly findings: Finding[];
  /** Permit keys that actually covered a hit — everything else is dead weight. */
  readonly used: Set<string>;
}

/**
 * Scan one file's text into an accumulating result. Exported so the suite can
 * plant a violation against a synthetic surface rather than writing one into
 * the tree.
 */
export function scanText(
  registry: Registry,
  file: string,
  text: string,
  into: ScanResult = { findings: [], used: new Set() },
): ScanResult {
  const index = permitIndex(registry);
  const lines = text.split("\n");
  for (const entry of registry.withheld) {
    for (const token of entry.match) {
      const pattern = tokenPattern(token);
      const permits = (index.get(token.toLowerCase()) ?? []).filter((p) => permitReaches(p, file));
      lines.forEach((line, i) => {
        pattern.lastIndex = 0;
        if (!pattern.test(line)) return;
        if (permits.length > 0) {
          for (const p of permits) into.used.add(permitKey(p.entry, token, p.surface));
          return;
        }
        into.findings.push({ file, line: i + 1, token, entry: entry.name, reason: entry.reason });
      });
    }
  }
  return into;
}

/**
 * A permit whose token no withheld entry claims carves nothing out (the
 * dependency roster is mostly this) and is not worth reporting; one that does
 * claim a withheld token yet never covers a hit is a loophole waiting to widen.
 */
export function deadPermits(registry: Registry, used: Set<string>): string[] {
  const withheld = new Set(registry.withheld.flatMap((e) => e.match.map((m) => m.toLowerCase())));
  const dead: string[] = [];
  for (const entry of registry.permitted) {
    for (const token of entry.match) {
      if (!withheld.has(token.toLowerCase())) continue;
      for (const surface of entry.surfaces) {
        if (!used.has(permitKey(entry.name, token, surface))) {
          dead.push(`${entry.name}: "${token}" on "${surface}" covers nothing`);
        }
      }
    }
  }
  return dead;
}

/** Existing dead permits may be removed, but new ones must never be normalized. */
export function advisoryDebtFailures(registry: Registry, dead: readonly string[]): string[] {
  const known = new Set(registry.advisoryDebt.deadPermits);
  return dead
    .filter((entry) => !known.has(entry))
    .map((entry) => `new naming advisory debt: ${entry}`);
}

export function trackedFiles(root: string): string[] {
  return execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
    cwd: root,
    maxBuffer: 1 << 28,
  })
    .split("\0")
    .filter((f) => f.length > 0);
}

/**
 * Authored files the naming gate must hold accountable: the index plus files
 * newly written in the worktree, excluding paths Git says are generated or
 * otherwise ignored. This keeps the gate effective before a new file is
 * staged without treating build output as authored text.
 */
export function authoredFiles(root: string): string[] {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    encoding: "utf8",
    cwd: root,
    maxBuffer: 1 << 28,
  })
    .split("\0")
    .filter((f) => f.length > 0);
}

export function loadRegistry(root: string): Registry {
  return parseRegistry(readFileSync(join(root, REGISTRY), "utf8"));
}

export function scanTree(root: string, registry: Registry = loadRegistry(root)): ScanResult {
  const result: ScanResult = { findings: [], used: new Set() };
  for (const file of authoredFiles(root).filter(inScope)) {
    let text: string;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch {
      continue;
    }
    scanText(registry, file, shippedSurfaceText(file, text), result);
  }
  const findings = result.findings.toSorted(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line,
  );
  return { findings, used: result.used };
}

function main(): void {
  const registry = loadRegistry(ROOT);
  const { findings, used } = scanTree(ROOT, registry);
  const dead = deadPermits(registry, used);
  const advisoryFailures = advisoryDebtFailures(registry, dead);
  if (dead.length > 0) {
    console.error(`naming: ${dead.length} advisory warning(s) (non-fatal)`);
    for (const d of dead) console.error(`    WARN ${d}`);
    console.error("");
  }
  if (findings.length > 0) {
    console.error(`\nnaming: ${findings.length} withheld name(s) on a user-facing surface\n`);
    for (const f of findings) {
      console.error(`    ${f.file}:${f.line}  "${f.token}" (${f.entry}) - ${f.reason}`);
    }
    console.error(
      `\n  Remove the name, or add a permitted entry to ${REGISTRY} with a category` +
        `\n  from docs/naming-carveouts.md and a stated reason. Fits no category - it is an edit.\n`,
    );
    process.exit(1);
  }
  if (advisoryFailures.length > 0) {
    console.error(`\nnaming: ${advisoryFailures.length} advisory debt violation(s)\n`);
    for (const failure of advisoryFailures) console.error(`    ${failure}`);
    console.error("");
    process.exit(1);
  }
  console.log("naming: ok");
}

const invoked = process.argv[1];
if (invoked !== undefined && resolve(invoked) === fileURLToPath(import.meta.url)) {
  main();
}
