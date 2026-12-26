import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Configuration } from "./config.ts";

export interface Target {
  /** The database address as the tools will read it. */
  readonly url: string;
  /** The file it came from. */
  readonly source: string;
}

/** `KEY=value` lines as an env file writes them: `export` allowed, quotes and trailing comments dropped. */
export function envValue(text: string, key: string): string | undefined {
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/u.exec(line);
    if (match?.[1] !== key) continue;
    const raw = match[2] ?? "";
    const quoted = /^(["'])(.*?)\1/u.exec(raw);
    const value = (quoted ? quoted[2] : raw.replace(/\s+#.*$/u, "")) ?? "";
    return value === "" ? undefined : value;
  }
  return undefined;
}

/**
 * The database address from the workspace's env files; the plugin has no environment of its own to
 * ask. A file that is missing is skipped; one that cannot be read throws, because the production
 * guard would otherwise run with no address to judge.
 */
export function databaseTarget(root: string, config: Configuration): Target | undefined {
  for (const file of config.envFiles) {
    let text: string;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT") continue;
      throw new Error(`${file} cannot be read (${code}), so the production check cannot run.`, {
        cause: error,
      });
    }
    const url = envValue(text, config.urlVariable);
    if (url !== undefined) return { url, source: file };
  }
  return undefined;
}

const LOCAL =
  /^(localhost|127(\.\d+){3}|\[?::1\]?|0\.0\.0\.0|host\.docker\.internal|[^.]*|.*\.(local|localhost|test))$/iu;

/** The host of an address (a URL or a `user:pass@host:port` style string); empty for a file database. */
export function hostOf(url: string): string {
  if (/^(sqlite|file):/iu.test(url)) return "";
  const match = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]*@)?(\[[^\]]+\]|[^:/?#]*)/iu.exec(url);
  return (match?.[1] ?? "").toLowerCase();
}

/** Why an address looks like production, or "" when it does not. Never includes the address itself. */
export function productionReason(url: string, config: Configuration): string {
  for (const pattern of config.productionPatterns) {
    const found = new RegExp(pattern, "iu").exec(url)?.[0];
    if (found !== undefined)
      return `the address contains "${found.replace(/^[^a-z]+|[^a-z]+$/giu, "")}"`;
  }
  const host = hostOf(url);
  if (config.remoteIsProduction && host !== "" && !LOCAL.test(host))
    return `the host ${host} is not this machine`;
  return "";
}
