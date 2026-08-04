/**
 * check-boundaries — static boundary linter for the gate. Enforces package ownership,
 * extension imports, the UI layer ban on raw box-drawing/width-math, and the
 * theme-binding crash class, plus an oversize advisory. Pure line/regex scan,
 * no TS compile.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.env["SYPI_BOUNDARIES_ROOT"]
  ? resolve(process.env["SYPI_BOUNDARIES_ROOT"])
  : join(dirname(fileURLToPath(import.meta.url)), "..");
const EXT_DIR = join(ROOT, "extensions");
const CORE_DIR = join(ROOT, "core");
const OPTIONAL_DIR = join(ROOT, "packages/extensions");
const OPTIONAL_TIERS = ["core", "optional"] as const;
const OPTIONAL_WORKSPACES = [
  "packages/extensions/core/*",
  "packages/extensions/optional/*",
] as const;
const OVERSIZE_LINES = 600;

// Box-drawing block U+2500..U+257F, built from an escaped-backslash string so
// THIS file never contains a literal box-drawing glyph (never trips its own rule).
const BOX_DRAWING = new RegExp("[\\u2500-\\u257f]", "u");
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*\/|\*)/u;

// Crash-class theme binding: a bare `<ident>.fg/.bg/.bold` where the ident
// ends in `theme`/`Theme` and is NOT immediately called (a method call is safe).
const BARE_THEME = /(?<![A-Za-z0-9_$])[A-Za-z0-9_$]*[Tt]heme\.(?:fg|bg|bold)\b(?!\s*\()/u;
// The fix seam itself defines/returns the raw methods — never flag it.
const THEME_BINDING_SKIP = "core/tui/span.ts";
const IMPORT_FROM = /(?:^|\s)from\s*["']([^"']+)["']/u;
const IMPORT_SIDE_EFFECT = /^\s*import\s*["']([^"']+)["']/u;
const IMPORT_DYNAMIC = /\bimport\s*\(\s*["']([^"']+)["']/u;
const BINDING_DECLARATION = /^\s*(?:import\s+(?!["'(])|export\s+(?:type\s+)?(?:\{|\*))/u;
const RAW_CREDENTIAL_STORE_BINDING =
  /\b(?:AuthStorage|AuthStorageBackend|CredentialStore|CredentialStoreUnavailableError|FileAuthStorageBackend|InMemoryAuthStorageBackend|InMemoryCredentialStore|Keyring[A-Za-z0-9_$]*|createAuthStorageBackend|keyringStore|readStoredCredential|writeStoredCredentialIfAbsent)\b/u;
const KEYRING_SPECIFIER = /(?:^|[/.-])keyring(?:[/.-]|$)/u;

// The compatibility debt starts frozen: every direct core import needs a
// committed site/count entry and the list must only shrink as SDK surface lands.
const CORE_CLIMB_PREFIX = "../../core/";
const ALLOWED_CLIMB = new Set(["../../test/harness.ts"]);
const OPTIONAL_PRODUCT_ENTRYPOINTS = new Set([
  "@synthryn/sypi-coding-agent/extension-api",
  "@synthryn/sypi-coding-agent/extension-report",
  "@synthryn/sypi-coding-agent/extension-ui",
]);

type Allowlist = {
  boxDrawing: Record<string, string>;
  widthMath: Record<string, string>;
  extensionCoreImports: Record<string, number>;
  extensionCoreImportCeiling: number;
  rootRuntimeFiles: readonly string[];
  oversizeLineCeilings: Record<string, number>;
  optionalCoreImports: Record<string, string>;
};

type Violation = { file: string; line: number; message: string };

function asStringMap(v: unknown): Record<string, string> {
  return v && typeof v === "object" ? (v as Record<string, string>) : {};
}

function asNonNegativeInteger(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
}

function asOversizeLineCeilings(v: unknown): Record<string, number> {
  if (v === undefined) return {};
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    throw new Error("invalid oversizeLineCeilings");
  }
  const ceilings: Record<string, number> = {};
  for (const [file, count] of Object.entries(v)) {
    const integer = asNonNegativeInteger(count);
    if (integer === undefined || integer <= OVERSIZE_LINES) {
      throw new Error(`invalid oversizeLineCeilings entry: ${file}`);
    }
    ceilings[file] = integer;
  }
  return ceilings;
}

function asRootRuntimeFiles(value: unknown): ReadonlySet<string> {
  if (!Array.isArray(value)) throw new Error("invalid rootRuntimeFiles");
  const files = new Set<string>();
  for (const entry of value) {
    if (
      typeof entry !== "string" ||
      (!entry.startsWith("core/") && !entry.startsWith("extensions/")) ||
      !entry.endsWith(".ts") ||
      files.has(entry)
    ) {
      throw new Error(`invalid rootRuntimeFiles entry: ${String(entry)}`);
    }
    files.add(entry);
  }
  return files;
}

function loadAllowlist(): Allowlist {
  const raw = readFileSync(join(ROOT, "scripts/check-boundaries-allowlist.json"), "utf8");
  const parsed = JSON.parse(raw) as {
    boxDrawing?: unknown;
    widthMath?: unknown;
    extensionCoreImports?: unknown;
    extensionCoreImportCeiling?: unknown;
    rootRuntimeFiles?: unknown;
    oversizeLineCeilings?: unknown;
    optionalCoreImports?: unknown;
  };
  const ceiling = asNonNegativeInteger(parsed.extensionCoreImportCeiling);
  if (ceiling === undefined) throw new Error("invalid extensionCoreImportCeiling");
  const extensionCoreImports: Record<string, number> = {};
  for (const [site, count] of Object.entries(asStringMap(parsed.extensionCoreImports))) {
    const integer = asNonNegativeInteger(count);
    if (integer === undefined || integer === 0) {
      throw new Error(`invalid extensionCoreImports entry: ${site}`);
    }
    extensionCoreImports[site] = integer;
  }
  const total = Object.values(extensionCoreImports).reduce((sum, count) => sum + count, 0);
  if (total !== ceiling) {
    throw new Error(
      `extensionCoreImportCeiling (${ceiling}) must equal current allowlist count (${total})`,
    );
  }
  return {
    boxDrawing: asStringMap(parsed.boxDrawing),
    widthMath: asStringMap(parsed.widthMath),
    extensionCoreImports,
    extensionCoreImportCeiling: ceiling,
    rootRuntimeFiles: asRootRuntimeFiles(parsed.rootRuntimeFiles),
    oversizeLineCeilings: asOversizeLineCeilings(parsed.oversizeLineCeilings),
    optionalCoreImports: asStringMap(parsed.optionalCoreImports),
  };
}

function ruleGroup(v: Violation): string {
  return v.message.startsWith("optional") || v.message.startsWith("root runtime")
    ? "optional-package ownership"
    : v.message.startsWith("cross-extension")
      ? "extension imports"
      : v.message.startsWith("crash-class")
        ? "theme-binding"
        : v.message.startsWith("raw box-drawing")
          ? "box-drawing"
          : "width-math";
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
      message: "optional workspace home is missing",
    });
  }
  for (const tier of OPTIONAL_TIERS) {
    if (!existsSync(join(OPTIONAL_DIR, tier))) {
      out.push({
        file: `packages/extensions/${tier}`,
        line: 0,
        message: `optional workspace tier is missing`,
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
        const rawBinding = RAW_CREDENTIAL_STORE_BINDING.exec(declaration)?.[0];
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
    const allowlisted = importSite in allow.optionalCoreImports;
    if (KEYRING_SPECIFIER.test(specifier) && !allowlisted) {
      out.push({
        file: relPath,
        line: index + 1,
        message: `optional package imports OS keyring access: "${specifier}"`,
      });
    }
    if (specifier.startsWith("@synthryn/sypi-coding-agent")) {
      if (!OPTIONAL_PRODUCT_ENTRYPOINTS.has(specifier) && !allowlisted) {
        out.push({
          file: relPath,
          line: index + 1,
          message: `optional package deep-imports product core: "${specifier}"`,
        });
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
        message: `optional package escapes its owning directory: "${specifier}"`,
      });
    }
  });
}

function isRuntimeSource(file: string): boolean {
  const path = rel(file);
  return !path.endsWith("/test.ts") && !path.endsWith(".test.ts");
}

function checkRootRuntimeFiles(
  files: readonly string[],
  allowed: ReadonlySet<string>,
  out: Violation[],
): void {
  const found = new Set(files.map(rel));
  for (const file of found) {
    if (allowed.has(file)) continue;
    out.push({
      file,
      line: 0,
      message:
        "root runtime file is new — place optional behavior under packages/extensions/core/ or packages/extensions/optional/",
    });
  }
  for (const file of allowed) {
    if (found.has(file)) continue;
    out.push({
      file,
      line: 0,
      message: "root runtime ownership entry is stale — remove it after package extraction",
    });
  }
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
          message: "optional package has no owning package.json",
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

function coreImportSite(file: string, specifier: string): string {
  return `${rel(file)}::${specifier}`;
}

function checkExtensionImports(
  file: string,
  lines: string[],
  allow: Allowlist,
  foundCoreImports: Map<string, number>,
  out: Violation[],
): void {
  const relPath = rel(file);
  lines.forEach((line, i) => {
    const spec = extractSpecifier(line);
    if (spec === undefined || !spec.startsWith("..") || ALLOWED_CLIMB.has(spec)) {
      return;
    }
    if (spec.startsWith(CORE_CLIMB_PREFIX)) {
      const site = coreImportSite(file, spec);
      const found = (foundCoreImports.get(site) ?? 0) + 1;
      foundCoreImports.set(site, found);
      const allowed = allow.extensionCoreImports[site] ?? 0;
      if (found > allowed) {
        out.push({
          file: relPath,
          line: i + 1,
          message: `extension deep-imports product core: "${spec}" — use @synthryn/sypi-coding-agent/extension-api public SDK instead`,
        });
      }
      return;
    }
    const kind = "cross-extension import — an extension may import only shared core modules";
    out.push({ file: relPath, line: i + 1, message: `${kind}: "${spec}"` });
  });
}

function checkUi(file: string, lines: string[], allow: Allowlist, out: Violation[]): void {
  const relPath = rel(file);
  const boxOk = relPath in allow.boxDrawing;
  const widthOk = relPath in allow.widthMath;
  if (boxOk && widthOk) {
    return;
  }
  lines.forEach((line, i) => {
    if (!boxOk && BOX_DRAWING.test(line) && !COMMENT_LINE.test(line)) {
      out.push({
        file: relPath,
        line: i + 1,
        message: "raw box-drawing char — use the core tui layer (frame/rule) instead",
      });
    }
    if (!widthOk && line.includes(".repeat(") && line.includes("visibleWidth")) {
      out.push({
        file: relPath,
        line: i + 1,
        message: "manual width-fill math (.repeat + visibleWidth) — use the core tui layer instead",
      });
    }
  });
}

/**
 * Rule 3: a bare theme paint/weight method passed as a value crashes when a
 * core/tui component later calls it standalone (`this` lost). Comment-leading
 * lines and the fix seam (`core/tui/span.ts`) are skipped.
 */
function checkThemeBinding(file: string, lines: string[], out: Violation[]): void {
  const relPath = rel(file);
  if (relPath === THEME_BINDING_SKIP) {
    return;
  }
  lines.forEach((line, i) => {
    if (COMMENT_LINE.test(line) || !BARE_THEME.test(line)) {
      return;
    }
    out.push({
      file: relPath,
      line: i + 1,
      message:
        "crash-class: bare theme method as value (theme.fg/.bg/.bold reads `this`) — pass boundTheme(theme).fg into core/tui, never a bare theme.fg",
    });
  });
}

function main(): void {
  const allow = loadAllowlist();
  const allExtensionFiles = walk(EXT_DIR);
  const extFiles = allExtensionFiles.filter(
    (file) => !file.endsWith("/test.ts") && !file.endsWith("\\test.ts"),
  );
  const coreFiles = walk(CORE_DIR).filter(
    (file) => !file.endsWith("/test.ts") && !file.endsWith("\\test.ts"),
  );

  const failures: Violation[] = [];
  const warnings: Violation[] = [];
  checkOptionalWorkspace(failures);
  const optionalFiles = optionalPackageFiles(allow, failures);
  checkRootRuntimeFiles(
    [...allExtensionFiles, ...coreFiles].filter(isRuntimeSource),
    allow.rootRuntimeFiles,
    failures,
  );
  const foundCoreImports = new Map<string, number>();
  const foundOversize = new Set<string>();

  for (const file of extFiles) {
    const lines = readFileSync(file, "utf8").split("\n");
    checkExtensionImports(file, lines, allow, foundCoreImports, failures);
    checkUi(file, lines, allow, failures);
    checkThemeBinding(file, lines, failures);
  }

  for (const [site, expected] of Object.entries(allow.extensionCoreImports)) {
    const found = foundCoreImports.get(site) ?? 0;
    if (found === expected) continue;
    const [file] = site.split("::", 1);
    failures.push({
      file: file ?? "scripts/check-boundaries-allowlist.json",
      line: 0,
      message: `stale extension core-import allowlist entry (${site} expects ${expected}, found ${found}) — remove or shrink it`,
    });
  }

  // A stale optional-package core-import exception is new debt: it makes a
  // future keyring/product-core violation easy to hide without covering a
  // current compatibility site.
  for (const [site, reason] of Object.entries(allow.optionalCoreImports)) {
    const [relFile, specifier] = site.split("::", 2);
    if (relFile === undefined || specifier === undefined) {
      failures.push({
        file: "scripts/check-boundaries-allowlist.json",
        line: 0,
        message: `invalid optional core-import allowlist key "${site}" — expected <path>::<specifier>`,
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
        message: `stale optional core-import allowlist entry (${site}: ${reason}) — remove it`,
      });
    }
  }

  // Theme binding also applies inside core — a core caller can pass a
  // bare theme method into another core/tui component just as fatally.
  for (const file of coreFiles) {
    checkThemeBinding(file, readFileSync(file, "utf8").split("\n"), failures);
  }

  // Oversize files remain advisory, but their recorded debt can only shrink.
  for (const file of [...extFiles, ...coreFiles, ...optionalFiles]) {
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

  // A stale UI exception is new debt: it makes a future raw UI violation easy
  // to hide without covering a current compatibility site.
  for (const [scope, map] of [
    ["boxDrawing", allow.boxDrawing],
    ["widthMath", allow.widthMath],
  ] as const) {
    for (const relPath of Object.keys(map)) {
      const abs = join(ROOT, relPath);
      let live = false;
      try {
        const lines = readFileSync(abs, "utf8").split("\n");
        live = lines.some((line) =>
          scope === "boxDrawing"
            ? BOX_DRAWING.test(line) && !COMMENT_LINE.test(line)
            : line.includes(".repeat(") && line.includes("visibleWidth"),
        );
      } catch {
        live = false;
      }
      if (!live) {
        failures.push({
          file: relPath,
          line: 0,
          message: `stale UI allowlist entry (${scope}) — remove it`,
        });
      }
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
