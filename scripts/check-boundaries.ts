/**
 * check-boundaries — static boundary linter for the gate. One rule: extension
 * packages import only the public API surface. Enforced for
 * packages/extensions/** runtime sources, plus the OS-keyring / credential-
 * store access ban, the workspace-glob declaration, and an oversize advisory.
 * The oversize ratchet additionally covers the product core sources under
 * packages/coding-agent/src — no import rules there, growth-block only.
 * Pure line/regex scan, no TS compile.
 *
 * SCOPE — the legacy kit (root core/ + extensions/) is deleted; residual
 * root trees in a stale checkout stay out of scope and are never flagged.
 * The import rule covers packages/extensions runtime files only; extension
 * test suites (`.test.ts` and `test.ts` files) are exempt so they can drive
 * the shared test harness (test/harness.ts -> packages/coding-agent/test/harness.ts)
 * and product internals for fixtures — the documented test-helper precedent.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.env["SYPI_BOUNDARIES_ROOT"]
  ? resolve(process.env["SYPI_BOUNDARIES_ROOT"])
  : join(dirname(fileURLToPath(import.meta.url)), "..");
const CORE_DIR = join(ROOT, "core");
const OPTIONAL_DIR = join(ROOT, "packages/extensions");
/** Product core sources ratcheted for size only; import rules never apply. */
const PRODUCT_OVERSIZE_DIR = join(ROOT, "packages/coding-agent/src");
const OPTIONAL_TIERS = ["core", "optional"] as const;
const OPTIONAL_WORKSPACES = [
  "packages/extensions/core/*",
  "packages/extensions/optional/*",
] as const;
const OVERSIZE_LINES = 600;

const IMPORT_FROM = /(?:^|\s)from\s*["']([^"']+)["']/u;
const IMPORT_SIDE_EFFECT = /^\s*import\s*["']([^"']+)["']/u;
const IMPORT_DYNAMIC = /\bimport\s*\(\s*["']([^"']+)["']/u;
const BINDING_DECLARATION = /^\s*(?:import\s+(?!["'(])|export\s+(?:type\s+)?(?:\{|\*))/u;
const RAW_CREDENTIAL_STORE_BINDING =
  /\b(?:AuthStorage|AuthStorageBackend|CredentialStore|CredentialStoreUnavailableError|FileAuthStorageBackend|InMemoryAuthStorageBackend|InMemoryCredentialStore|Keyring[A-Za-z0-9_$]*|createAuthStorageBackend|keyringStore|readStoredCredential|writeStoredCredentialIfAbsent)\b/u;
const KEYRING_SPECIFIER = /(?:^|[/.-])keyring(?:[/.-]|$)/u;

// The complete public product surface an extension package may import.
const PUBLIC_EXTENSION_SDK = new Set([
  "@synthryn/sypi-coding-agent/extension-api",
  "@synthryn/sypi-coding-agent/extension-ui",
  "@synthryn/sypi-coding-agent/extension-report",
]);
// Host packages and their documented subpaths; anything else under
// @synthryn/ is product-internal (main barrel, deep paths, other extensions).
const ALLOWED_EXACT_IMPORTS = new Set(["@synthryn/sypi-tui", "@synthryn/sypi-ai", "typebox"]);
const ALLOWED_PREFIX_IMPORTS = ["@synthryn/sypi-ai/", "typebox/"];

type Allowlist = {
  oversizeLineCeilings: Record<string, number>;
  documentedImports: Record<string, string>;
};

type Violation = { file: string; line: number; message: string };

function asNonNegativeInteger(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
}

function asOversizeLineCeilings(v: unknown): Record<string, number> {
  if (v === undefined) return {};
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    throw new Error(
      `invalid oversizeLineCeilings in ${ALLOWLIST_FILE} — fix it to an object of file -> integer ceiling entries`,
    );
  }
  const ceilings: Record<string, number> = {};
  for (const [file, count] of Object.entries(v)) {
    const integer = asNonNegativeInteger(count);
    if (integer === undefined || integer <= OVERSIZE_LINES) {
      throw new Error(
        `invalid oversizeLineCeilings entry "${file}" in ${ALLOWLIST_FILE} — fix it to an integer above ${OVERSIZE_LINES}`,
      );
    }
    ceilings[file] = integer;
  }
  return ceilings;
}

function asDocumentedImports(v: unknown): Record<string, string> {
  if (v === undefined) return {};
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    throw new Error(
      `invalid documentedImports in ${ALLOWLIST_FILE} — fix it to an object of <path>::<specifier> -> reason entries`,
    );
  }
  const imports: Record<string, string> = {};
  for (const [site, reason] of Object.entries(v)) {
    if (typeof reason !== "string" || !site.includes("::")) {
      throw new Error(
        `invalid documentedImports entry "${site}" in ${ALLOWLIST_FILE} — fix the key to <path>::<specifier>`,
      );
    }
    imports[site] = reason;
  }
  return imports;
}

const ALLOWLIST_FILE = "scripts/check-boundaries-allowlist.json";

function loadAllowlist(): Allowlist {
  const raw = readFileSync(join(ROOT, ALLOWLIST_FILE), "utf8");
  const parsed = JSON.parse(raw) as {
    oversizeLineCeilings?: unknown;
    documentedImports?: unknown;
  };
  return {
    oversizeLineCeilings: asOversizeLineCeilings(parsed.oversizeLineCeilings),
    documentedImports: asDocumentedImports(parsed.documentedImports),
  };
}

function ruleGroup(v: Violation): string {
  if (
    v.message.startsWith("optional package imports OS keyring") ||
    v.message.startsWith("optional package imports raw credential-store")
  ) {
    return "optional credential access";
  }
  if (v.message.startsWith("optional")) {
    return "optional-package ownership";
  }
  // A complaint about the allowlist's own shape is a schema failure, not a
  // finding about the file the entry names.
  if (v.file === ALLOWLIST_FILE) {
    return "allowlist format";
  }
  return "oversize advisory";
}

function checkOptionalWorkspace(out: Violation[]): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  } catch (error) {
    out.push({
      file: "package.json",
      line: 0,
      message: `optional workspace manifest is unreadable: ${error instanceof Error ? error.message : String(error)}`,
    });
    return;
  }
  const workspaces =
    typeof parsed === "object" && parsed !== null && "workspaces" in parsed
      ? (parsed as { workspaces?: unknown }).workspaces
      : undefined;
  if (
    !Array.isArray(workspaces) ||
    !OPTIONAL_WORKSPACES.every((glob) => workspaces.includes(glob))
  ) {
    out.push({
      file: "package.json",
      line: 0,
      message: `optional workspace must declare ${OPTIONAL_WORKSPACES.map((glob) => `"${glob}"`).join(" and ")}`,
    });
  }
  if (!existsSync(OPTIONAL_DIR)) {
    out.push({
      file: "packages/extensions",
      line: 0,
      message: "optional workspace home is missing — restore the packages/extensions tree",
    });
  }
  for (const tier of OPTIONAL_TIERS) {
    if (!existsSync(join(OPTIONAL_DIR, tier))) {
      out.push({
        file: `packages/extensions/${tier}`,
        line: 0,
        message: `optional workspace tier is missing — restore the tier directory (packages/extensions/${tier})`,
      });
    }
  }
}

function checkOptionalPackage(
  file: string,
  packageDir: string,
  allow: Allowlist,
  out: Violation[],
): void {
  const relPath = rel(file);
  const lines = readFileSync(file, "utf8").split("\n");
  let declaration = "";
  let declarationLine = 0;
  lines.forEach((line, index) => {
    if (declaration === "" && BINDING_DECLARATION.test(line)) {
      declaration = line;
      declarationLine = index + 1;
    } else if (declaration !== "") {
      declaration += `\n${line}`;
    }

    if (declaration !== "") {
      const importedFrom = IMPORT_FROM.exec(declaration)?.[1];
      if (importedFrom !== undefined) {
        // The public SDK barrel is the host's own export decision: a
        // credential-store binding it ships (keyringStore and friends on
        // extension-api/auth) is the sanctioned surface, not raw access.
        const rawBinding = PUBLIC_EXTENSION_SDK.has(importedFrom)
          ? undefined
          : RAW_CREDENTIAL_STORE_BINDING.exec(declaration)?.[0];
        if (rawBinding !== undefined) {
          out.push({
            file: relPath,
            line: declarationLine,
            message: `optional package imports raw credential-store binding: "${rawBinding}" — use the opaque host capability`,
          });
        }
        declaration = "";
      } else if (line.includes(";") || /^\s*import\s*["']/u.test(declaration)) {
        declaration = "";
      }
    }

    const specifier = extractSpecifier(line);
    if (specifier === undefined) return;
    const importSite = `${relPath}::${specifier}`;
    if (importSite in allow.documentedImports) return;
    if (KEYRING_SPECIFIER.test(specifier)) {
      out.push({
        file: relPath,
        line: index + 1,
        message:
          `optional package imports OS keyring access: "${specifier}"` +
          " — use the opaque host capability from @synthryn/sypi-coding-agent/extension-api",
      });
      return;
    }
    if (specifier.startsWith("@synthryn/")) {
      const message = classifyProductImport(specifier);
      if (message !== undefined) {
        out.push({ file: relPath, line: index + 1, message });
      }
      return;
    }
    if (!specifier.startsWith(".")) return;
    const target = resolve(dirname(file), specifier);
    const fromCore = relative(CORE_DIR, target);
    if (
      fromCore === "" ||
      (fromCore !== ".." && !fromCore.startsWith("../") && !fromCore.startsWith("..\\"))
    ) {
      out.push({
        file: relPath,
        line: index + 1,
        message: `optional package deep-imports root core: "${specifier}" — use @synthryn/sypi-coding-agent/extension-api`,
      });
      return;
    }
    const fromPackage = relative(packageDir, target);
    if (fromPackage === ".." || fromPackage.startsWith("../") || fromPackage.startsWith("..\\")) {
      out.push({
        file: relPath,
        line: index + 1,
        message:
          `optional package escapes its owning directory: "${specifier}"` +
          " — move the import target inside the package directory",
      });
    }
  });
}

/** The one public-import rule: only the documented product surface passes. */
function classifyProductImport(specifier: string): string | undefined {
  if (PUBLIC_EXTENSION_SDK.has(specifier)) return undefined;
  if (ALLOWED_EXACT_IMPORTS.has(specifier)) return undefined;
  if (ALLOWED_PREFIX_IMPORTS.some((prefix) => specifier.startsWith(prefix))) return undefined;
  return `optional package deep-imports product core: "${specifier}" — use @synthryn/sypi-coding-agent/extension-api`;
}

function isRuntimeSource(file: string): boolean {
  const path = rel(file);
  return !path.endsWith("/test.ts") && !path.endsWith(".test.ts");
}

function optionalPackageFiles(allow: Allowlist, out: Violation[]): string[] {
  if (!existsSync(OPTIONAL_DIR)) return [];
  const files: string[] = [];
  for (const tier of OPTIONAL_TIERS) {
    const tierDir = join(OPTIONAL_DIR, tier);
    if (!existsSync(tierDir)) continue;
    for (const entry of readdirSync(tierDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const packageDir = join(tierDir, entry.name);
      if (!existsSync(join(packageDir, "package.json"))) {
        out.push({
          file: rel(packageDir),
          line: 0,
          message:
            "optional package has no owning package.json — add a package.json with the package name and a build script",
        });
      }
      const packageFiles = walk(packageDir).filter(isRuntimeSource);
      for (const file of packageFiles) checkOptionalPackage(file, packageDir, allow, out);
      files.push(...packageFiles);
    }
  }
  return files;
}

function byFileLine(a: Violation, b: Violation): number {
  return a.file.localeCompare(b.file) || a.line - b.line;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") {
        continue;
      }
      out.push(...walk(full));
    } else if (entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function rel(file: string): string {
  return relative(ROOT, file).split("\\").join("/");
}

function extractSpecifier(line: string): string | undefined {
  const m = IMPORT_SIDE_EFFECT.exec(line) ?? IMPORT_DYNAMIC.exec(line) ?? IMPORT_FROM.exec(line);
  return m?.[1];
}

function main(): void {
  const allow = loadAllowlist();
  const failures: Violation[] = [];
  const warnings: Violation[] = [];
  checkOptionalWorkspace(failures);
  const optionalFiles = optionalPackageFiles(allow, failures);
  const productFiles = existsSync(PRODUCT_OVERSIZE_DIR)
    ? walk(PRODUCT_OVERSIZE_DIR).filter(isRuntimeSource)
    : [];
  const foundOversize = new Set<string>();

  // Oversize files remain advisory, but their recorded debt can only shrink.
  for (const file of [...optionalFiles, ...productFiles]) {
    const count = readFileSync(file, "utf8").split("\n").length;
    if (count > OVERSIZE_LINES) {
      const path = rel(file);
      foundOversize.add(path);
      const ceiling = allow.oversizeLineCeilings[path];
      if (ceiling === undefined) {
        failures.push({
          file: path,
          line: count,
          message: `new oversize advisory debt: ${count} lines (> ${OVERSIZE_LINES}) — split it; do not add a ceiling`,
        });
        continue;
      }
      if (count > ceiling) {
        failures.push({
          file: path,
          line: count,
          message: `oversize advisory debt grew from ${ceiling} to ${count} lines — split it instead`,
        });
        continue;
      }
      warnings.push({
        file: path,
        line: count,
        message: `oversize: ${count} lines (> ${OVERSIZE_LINES})`,
      });
    }
  }

  for (const path of Object.keys(allow.oversizeLineCeilings)) {
    if (foundOversize.has(path)) continue;
    failures.push({
      file: path,
      line: 0,
      message: "stale oversize advisory debt entry — remove it after the file is below the limit",
    });
  }

  // A stale documented import exception is new debt: it makes a future
  // product-internal/keyring violation easy to hide without covering a
  // current compatibility site.
  for (const [site, reason] of Object.entries(allow.documentedImports)) {
    const [relFile, specifier] = site.split("::", 2);
    if (relFile === undefined || specifier === undefined) {
      failures.push({
        file: ALLOWLIST_FILE,
        line: 0,
        message: `invalid documented import allowlist key "${site}" — expected <path>::<specifier>`,
      });
      continue;
    }
    const abs = join(ROOT, relFile);
    let live = false;
    try {
      live = readFileSync(abs, "utf8")
        .split("\n")
        .some((line) => extractSpecifier(line) === specifier);
    } catch {
      live = false;
    }
    if (!live) {
      failures.push({
        file: relFile,
        line: 0,
        message: `stale documented import allowlist entry (${site}: ${reason}) — remove it`,
      });
    }
  }

  if (failures.length > 0) {
    console.error(`\ncheck-boundaries: ${failures.length} violation(s)\n`);
    const groups = new Map<string, Violation[]>();
    for (const v of failures) {
      const g = groups.get(ruleGroup(v)) ?? [];
      g.push(v);
      groups.set(ruleGroup(v), g);
    }
    for (const [group, vs] of groups) {
      console.error(`  [${group}]`);
      for (const v of vs.toSorted(byFileLine)) {
        console.error(`    ${v.file}:${v.line}  ${v.message}`);
      }
      console.error("");
    }
  }

  if (warnings.length > 0) {
    console.error(`check-boundaries: ${warnings.length} advisory warning(s) (non-fatal)`);
    for (const v of warnings.toSorted(byFileLine)) {
      console.error(`    WARN ${v.file}${v.line > 0 ? `:${v.line}` : ""}  ${v.message}`);
    }
    console.error("");
  }

  if (failures.length > 0) {
    process.exit(1);
  }
  console.log("check-boundaries: ok");
}

main();
