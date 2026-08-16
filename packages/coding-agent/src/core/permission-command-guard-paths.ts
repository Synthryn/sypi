const SYSTEM_ROOTS = new Set([
  "Applications",
  "Library",
  "System",
  "Users",
  "Volumes",
  "bin",
  "boot",
  "dev",
  "etc",
  "home",
  "lib",
  "lib64",
  "opt",
  "private",
  "root",
  "sbin",
  "srv",
  "sys",
  "usr",
  "var",
]);

/** Directory names that hold user home directories on the platforms we run on. */
const HOME_ROOTS = new Set(["Users", "home"]);

/** Trailing slashes removed, empty string preserved. */
function trimPath(raw: string): string {
  return raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
}

/**
 * Is a deletion target catastrophic (root, home, cwd, system dirs, globs)?
 *
 * This scope is deliberately narrow. It answers whether a path would delete a
 * root, not whether the operation would cause other harm. A path inside a home
 * directory is not a hit here. {@link isHomeSubtreePath} flags that separately
 * at a lower severity because deleting `~/Projects` warrants a warning, but a
 * should be warned about but not one a blanket-allow ruleset should be overruled
 * on.
 */
export function isRiskyPath(raw: string): boolean {
  if (/^\/+$/.test(raw)) return true; // "/", "//", "///" — all resolve to root
  const p = trimPath(raw);
  if (p === "") return false;
  if (p === "/" || p === "/*") return true;
  if (p === "~" || p === "~/*") return true;
  if (p === "$HOME" || p === "${HOME}" || p === "$HOME/*" || p === "${HOME}/*") return true;
  if (p === "." || p === ".." || p === "*" || p === "./*" || p === "../*") return true;
  if (p.startsWith("/")) {
    const parts = p.split("/").filter((c) => c !== "");
    if (parts.length === 1) return true;
    const first = parts[0];
    if (first !== undefined && SYSTEM_ROOTS.has(first) && parts.length <= 2) return true;
  }
  return false;
}

/**
 * A top-level directory inside somebody's home: `~/Projects`, `$HOME/src`,
 * `/Users/me/Documents`, `/home/me/work`. One level only. `~/Projects/app` is
 * a project, and deleting one is ordinary work.
 */
export function isHomeSubtreePath(raw: string): boolean {
  const p = trimPath(raw);
  if (p === "") return false;
  const homeRelative = /^(?:~|\$HOME|\$\{HOME\})\/(.+)$/.exec(p);
  if (homeRelative !== null) return !(homeRelative[1] ?? "").includes("/");
  if (!p.startsWith("/")) return false;
  const parts = p.split("/").filter((c) => c !== "");
  const first = parts[0];
  return first !== undefined && HOME_ROOTS.has(first) && parts.length === 3;
}

/** A path below a named project in the user's home. */
export function isHomeProjectPath(raw: string): boolean {
  const p = trimPath(raw);
  if (p === "") return false;
  const homeRelative = /^(?:~|\$HOME|\$\{HOME\})\/(.+)$/.exec(p);
  if (homeRelative !== null) return (homeRelative[1] ?? "").split("/").length >= 2;
  if (!p.startsWith("/")) return false;
  const parts = p.split("/").filter((c) => c !== "");
  const first = parts[0];
  return first !== undefined && HOME_ROOTS.has(first) && parts.length >= 4;
}

/**
 * Files whose contents decide what runs later or who may log in. A write aimed
 * at one of these is persistence, not output. The delivery form can be
 * a shell redirect or a path handed to a writer as an argument.
 */
const SENSITIVE_WRITE_PREFIXES: readonly string[] = [
  "/etc/",
  "~/.ssh/",
  "~/.aws/",
  "~/.gnupg/",
  "~/.config/git/",
  "~/Library/LaunchAgents/",
  "/Library/LaunchAgents/",
  "/Library/LaunchDaemons/",
  "/var/spool/cron/",
];

/** Individually named files with the same weight as the prefixes above. */
const SENSITIVE_WRITE_FILES: ReadonlySet<string> = new Set([
  "~/.bashrc",
  "~/.bash_profile",
  "~/.profile",
  "~/.zshrc",
  "~/.zshenv",
  "~/.zprofile",
  "~/.netrc",
  "~/.npmrc",
  "~/.gitconfig",
  "/etc/hosts",
  "/etc/passwd",
  "/etc/sudoers",
]);

/**
 * Rewrite every spelling of "inside the user's home" to a single `~/…` form, so
 * one roster covers `~`, `$HOME`, `/Users/<name>` and `/home/<name>` alike.
 */
function homeNormalized(raw: string): string {
  const p = trimPath(raw.trim());
  const expansion = /^(?:~|\$HOME|\$\{HOME\})(\/.*)?$/.exec(p);
  if (expansion !== null) return `~${expansion[1] ?? ""}`;
  const parts = p.split("/").filter((c) => c !== "");
  const first = parts[0];
  if (p.startsWith("/") && first !== undefined && HOME_ROOTS.has(first) && parts.length >= 2) {
    return `~/${parts.slice(2).join("/")}`.replace(/\/$/, "");
  }
  return p;
}

/** Is a write target a credential, login, or persistence file? */
export function isSensitiveWriteTarget(raw: string): boolean {
  const p = homeNormalized(raw);
  if (SENSITIVE_WRITE_FILES.has(p)) return true;
  // The guarded directory itself counts: `cp key ~/.ssh/` lands inside it.
  return SENSITIVE_WRITE_PREFIXES.some((prefix) => p.startsWith(prefix) || `${p}/` === prefix);
}

/**
 * Is a mutation target not provably inside the current working directory?
 * Command inspection has no filesystem or cwd authority, so absolute paths,
 * traversal, home expansion, and runtime-produced paths stay opaque.
 */
export function isExternalMutationPath(raw: string): boolean {
  const path = raw.trim();
  if (path === "" || path === "-") return true;
  if (["$", "`", "*", "?", "{", "}", "[", "]"].some((character) => path.includes(character))) {
    return true;
  }
  if (path === "." || path === "./" || path.startsWith("./")) {
    return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path);
  }
  return (
    path.startsWith("/") ||
    path.startsWith("~") ||
    path.startsWith("$") ||
    path.startsWith("`") ||
    /^[A-Za-z]:[\\/]/.test(path) ||
    path.startsWith("\\\\") ||
    /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path)
  );
}
