import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { ALIAS, type AddedHost, type State } from "./state.ts";

export interface Host {
  /** A digest of where ssh would really connect and how; set by `resolveHost`. */
  approval?: string;
  /** The ProxyJump or ProxyCommand ssh would use. */
  proxy?: string;
  alias: string;
  source: "config" | "added";
  /** What ssh is given after `--`: the alias for config hosts, `[user@]host` for added ones. */
  destination: string;
  port: number | null;
  /** Human-readable `user@host:port`; also the identity an approval is bound to. */
  target: string;
}

interface Block {
  aliases: string[];
  hostName?: string;
  user?: string;
  port?: number;
}

/** Why a program may have failed: set where SyPi runs this package in the command sandbox. */
export const sandboxNote = (): string => {
  const note = process.env["SYPI_PLUGIN_SANDBOX_NOTE"];
  return note === undefined ? "" : ` ${note}`;
};

const MAX_INCLUDE_DEPTH = 4;
const unquote = (token: string) => token.replace(/^"(.*)"$/u, "$1");

/** `~/` needs the runtime's home and a relative path needs the `.ssh` folder under it; without one, nothing matches. */
function expandInclude(pattern: string, base: string, home: string): string[] {
  if (pattern.startsWith("~/") ? home === "" : !isAbsolute(pattern) && base === "") return [];
  const expanded = pattern.startsWith("~/") ? join(home, pattern.slice(2)) : pattern;
  const full = isAbsolute(expanded) ? expanded : resolve(base, expanded);
  const name = basename(full);
  if (!name.includes("*") && !name.includes("?")) return [full];
  // shortcut: only the last path segment may be a wildcard; upgrade if configs glob directories.
  const matcher = new RegExp(
    `^${name
      .replaceAll(/[.+^${}()|[\]\\]/gu, "\\$&")
      .replaceAll("*", ".*")
      .replaceAll("?", ".")}$`,
    "u",
  );
  try {
    return readdirSync(dirname(full))
      .filter((entry: string) => matcher.test(entry))
      .toSorted((a: string, b: string) => a.localeCompare(b))
      .map((entry: string) => join(dirname(full), entry));
  } catch {
    return [];
  }
}

function collect(path: string, out: Block[], depth: number, seen: Set<string>, home: string): void {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return;
  }
  if (seen.has(path)) return;
  seen.add(path);
  let block: Block | undefined;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/u.exec(line);
    if (!match?.[1] || match[2] === undefined) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === "include" && depth < MAX_INCLUDE_DEPTH) {
      block = undefined;
      for (const pattern of value.split(/\s+/u))
        for (const file of expandInclude(
          unquote(pattern),
          home === "" ? "" : join(home, ".ssh"),
          home,
        ))
          collect(file, out, depth + 1, seen, home);
    } else if (key === "host") {
      // Wildcard/negated patterns are defaults, not hosts someone can pick.
      const aliases = value
        .split(/\s+/u)
        .map(unquote)
        .filter((alias) => ALIAS.test(alias));
      block = { aliases };
      out.push(block);
    } else if (key === "match") block = undefined;
    else if (block && key === "hostname" && block.hostName === undefined)
      block.hostName = unquote(value);
    else if (block && key === "user" && block.user === undefined) block.user = unquote(value);
    else if (block && key === "port" && block.port === undefined && /^\d{1,5}$/u.test(value))
      block.port = Number(value);
  }
}

/**
 * The ssh config file in use: the alternate `configPath`, else `.ssh/config` under the runtime's
 * home; "" when neither exists to name (no home given). Never the passwd home.
 */
export const configFile = (configPath: string, home: string) =>
  configPath !== "" ? configPath : home === "" ? "" : join(home, ".ssh", "config");

const targetOf = (user: string | undefined, host: string, port: number | null | undefined) =>
  `${user ? `${user}@` : ""}${host}${port ? `:${port}` : ""}`;

export function configHosts(configPath: string, home = ""): Host[] {
  const blocks: Block[] = [];
  const file = configFile(configPath, home);
  if (file !== "") collect(file, blocks, 0, new Set(), home);
  const hosts = new Map<string, Host>();
  for (const block of blocks)
    for (const alias of block.aliases)
      if (!hosts.has(alias))
        hosts.set(alias, {
          alias,
          source: "config",
          destination: alias,
          port: null,
          target: targetOf(block.user, block.hostName ?? alias, block.port),
        });
  return [...hosts.values()];
}

const DESTINATION =
  /^(?:([A-Za-z0-9._-]+)@)?([A-Za-z0-9_][A-Za-z0-9._-]*|\[[0-9A-Fa-f:.]+\])(?::(\d{1,5}))?$/u;

export function parseAdded(line: string): AddedHost {
  const tokens = line.trim().split(/\s+/u);
  const spec = tokens.length === 2 ? tokens[1] : tokens[0];
  const match = tokens.length <= 2 && spec ? DESTINATION.exec(spec) : null;
  const port = match?.[3] === undefined ? null : Number(match[3]);
  if (!match?.[2] || (port !== null && (port < 1 || port > 65535)))
    throw new Error("Use: [alias] [user@]host[:port]");
  const host = match[2].replace(/^\[(.*)\]$/u, "$1");
  const alias = tokens.length === 2 ? (tokens[0] ?? "") : host;
  if (!ALIAS.test(alias)) throw new Error(`"${alias}" is not a valid alias`);
  return { alias, destination: match[1] ? `${match[1]}@${host}` : host, port };
}

export function allHosts(state: State, home = ""): Host[] {
  const config = configHosts(state.settings.configPath, home);
  const taken = new Set(config.map((host) => host.alias));
  const added = state.added
    .filter((host) => !taken.has(host.alias))
    .map((host): Host => ({
      alias: host.alias,
      source: "added",
      destination: host.destination,
      port: host.port,
      target: targetOf(undefined, host.destination, host.port),
    }));
  return [...config, ...added];
}

export const isApproved = (state: State, host: Host) =>
  host.approval !== undefined && state.approved[host.alias]?.target === host.approval;
