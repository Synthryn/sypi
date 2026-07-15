/**
 * jardopi-slop/frontend — frontend-file / frontend-repo detection.
 *
 * ~30 of the seeded tropes are CSS/Tailwind/JSX visual defaults (`scope:'frontend'`).
 * Firing them on a backend TypeScript repo is pure noise, so a frontend-scoped
 * rule runs only when the file is a frontend file OR the repo itself signals a
 * frontend (a react/vue/svelte/tailwind dependency, a `tailwind.config.*`, or an
 * `index.html`). `scope:'any'` rules ignore this gate entirely.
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
export function frontendGateOpen(path: string, repoIsFrontend: boolean): boolean {
  return repoIsFrontend || isFrontendFile(path);
}
