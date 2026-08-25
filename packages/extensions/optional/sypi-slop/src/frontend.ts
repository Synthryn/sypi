/**
 * sypi-slop/frontend: narrow frontend-file and repository detection. A repo
 * dependency alone never makes every TypeScript file a UI surface.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FRONTEND_EXTENSIONS = [
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".tsx",
  ".jsx",
  ".vue",
  ".svelte",
  ".html",
  ".htm",
  ".mdx",
  ".astro",
  ".svg",
];

/** True when a path's extension is a frontend one (pure). */
export function isFrontendFile(path: string): boolean {
  const lower = path.toLowerCase();
  return FRONTEND_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

const TAILWIND_CONFIGS = [
  "tailwind.config.js",
  "tailwind.config.cjs",
  "tailwind.config.mjs",
  "tailwind.config.ts",
];

const FRONTEND_DEP_PATTERN =
  /^(?:react|react-dom|preact|solid-js|vue|@vue\/|svelte|@sveltejs\/|next|nuxt|astro|@angular\/core|tailwindcss|@remix-run\/)/;

const FRONTEND_SOURCE_EXTENSIONS = [".ts", ".js", ".mts", ".mjs", ".cts", ".cjs"];
const FRONTEND_PATH_SEGMENTS = new Set([
  "app",
  "client",
  "components",
  "frontend",
  "pages",
  "routes",
  "styles",
  "ui",
  "web",
]);
const FRONTEND_CONTENT_PATTERN =
  /(?:\bclassName\s*=|\bcreateRoot\s*\(|\bhydrateRoot\s*\(|\bdefineComponent\s*\(|\bcreateApp\s*\(|from\s+["'](?:react|preact|solid-js|vue|svelte|next\/|@angular\/core))/u;

/** Dependency + devDependency names declared in a parsed package.json. */
function dependencyNames(pkg: unknown): string[] {
  if (typeof pkg !== "object" || pkg === null) return [];
  const record = pkg as Record<string, unknown>;
  const names: string[] = [];
  for (const key of ["dependencies", "devDependencies"] as const) {
    const group = record[key];
    if (typeof group === "object" && group !== null) names.push(...Object.keys(group));
  }
  return names;
}

/**
 * True when the repo at `cwd` signals a frontend: an `index.html`, a
 * `tailwind.config.*`, or a package.json declaring a frontend framework/Tailwind
 * dependency. A missing or malformed package.json is simply not a signal.
 */
export function detectRepoFrontend(cwd: string): boolean {
  if (existsSync(join(cwd, "index.html"))) return true;
  if (TAILWIND_CONFIGS.some((name) => existsSync(join(cwd, name)))) return true;
  let pkg: unknown;
  try {
    pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  } catch {
    return false;
  }
  return dependencyNames(pkg).some((name) => FRONTEND_DEP_PATTERN.test(name));
}

/**
 * Whether a `scope:'frontend'` rule may fire on `path` given the repo signal.
 * `scope:'any'` callers never consult this — they always run.
 */
export function frontendGateOpen(
  path: string,
  repoIsFrontend: boolean,
  text: string = "",
): boolean {
  if (isFrontendFile(path)) return true;
  if (!repoIsFrontend) return false;

  const normalized = path.replace(/\\/g, "/").toLowerCase();
  const segments = normalized.split("/");
  const base = segments.at(-1) ?? "";
  const sourceExtension = FRONTEND_SOURCE_EXTENSIONS.some((extension) => base.endsWith(extension));
  if (!sourceExtension) return false;
  const stem = base.slice(0, base.lastIndexOf("."));
  if (
    FRONTEND_PATH_SEGMENTS.has(stem) ||
    segments.some((segment) => FRONTEND_PATH_SEGMENTS.has(segment))
  ) {
    return true;
  }
  return FRONTEND_CONTENT_PATTERN.test(text.slice(0, 32_000));
}
