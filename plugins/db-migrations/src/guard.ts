import { readdirSync, readFileSync } from "node:fs";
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

/** Every host an address may connect to: a list in the authority, and `host=`/`hostaddr=`. */
function hostsOf(url: string): string[] {
  if (/^(sqlite|file):/iu.test(url)) return [];
  const named = [
    ...url.matchAll(/(?:^|[?&;\s])(?:host(?:addr)?|server|data source)\s*=\s*'?([^&\s'#]*)/giu),
  ].flatMap((match) => decodeURIComponent(match[1] ?? "").split(","));
  // `key=value` connection strings have no authority.
  const authority = /^\s*\w+\s*=/u.test(url)
    ? ""
    : (/^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/?#]*@)?([^/?#]*)/iu.exec(url)?.[1] ?? "");
  const listed = authority.split(",").map((part) => /^(\[[^\]]*\]|[^:]*)/u.exec(part)?.[1] ?? "");
  return [...listed, ...named].filter(Boolean).map((host) => host.toLowerCase());
}

const remote = (host: string) => !host.startsWith("/") && !LOCAL.test(host);

/** The host of an address, a remote one first; empty for a file or a local socket. */
export function hostOf(url: string): string {
  const hosts = hostsOf(url);
  return hosts.find(remote) ?? hosts[0] ?? "";
}

/** Why an address looks like production, or "" when it does not. Never includes the address itself. */
export function productionReason(url: string, config: Configuration): string {
  for (const pattern of config.productionPatterns) {
    const found = new RegExp(pattern, "iu").exec(url)?.[0];
    if (found !== undefined)
      return `the address contains "${found.replace(/^[^a-z]+|[^a-z]+$/giu, "")}"`;
  }
  const host = hostOf(url);
  if (config.remoteIsProduction && host !== "" && remote(host))
    return `the host ${host} is not this machine`;
  if (/[?&\s]service\s*=/iu.test(url))
    return "the address names a connection service, so the host is unknown";
  return "";
}

/** A workspace file without its comment lines; empty when there is none. */
function source(root: string, file: string): string {
  try {
    return readFileSync(join(root, file), "utf8").replaceAll(/^\s*(?:#|\/\/).*$/gmu, "");
  } catch {
    return "";
  }
}

const folders = (root: string): string[] => {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
};

/** The addresses a tool's own settings lead to besides the env one, or why they cannot be told. */
function ownTargets(
  root: string,
  kind: string,
  dir: string,
  dataSource: string,
  config: Configuration,
): { urls: string[]; unknown?: string } {
  const variable = config.urlVariable;
  const named = new RegExp(`\\b${variable}\\b`, "u");
  const urls: string[] = [];
  const unknown = (file: string) => ({
    urls,
    unknown: `${file} does not show that it connects to ${variable}, so the real target is unknown`,
  });
  // shortcut: text search, not a parse of each config language; anything it cannot follow asks.
  const reads = (...files: string[]) =>
    files.some((file) => named.test(source(root, file))) ? { urls } : unknown(files[0] ?? kind);
  switch (kind) {
    case "prisma": {
      const other = ["ts", "js", "mjs"]
        .map((e) => `prisma.config.${e}`)
        .find((f) => source(root, f));
      if (other) return unknown(other);
      const schema = dir.replace(/migrations$/u, "schema.prisma");
      const block = /datasource\s+\w+\s*\{([^}]*)\}/u.exec(source(root, schema))?.[1] ?? "";
      const set = [
        ...block.matchAll(
          /\b(?:url|directUrl|shadowDatabaseUrl)\s*=\s*(?:env\(\s*"([^"]*)"\s*\)|"([^"]*)")/gu,
        ),
      ];
      if (set.length === 0) return unknown(schema);
      for (const [, name, literal] of set) {
        if (literal !== undefined) urls.push(literal);
        else if (name !== variable) {
          const found = config.envFiles.flatMap(
            (file) => envValue(source(root, file), name ?? "") ?? [],
          );
          if (found.length === 0)
            return { urls, unknown: `${schema} connects to ${name}, which no env file sets` };
          urls.push(...found);
        }
      }
      return { urls };
    }
    case "knex": {
      const file =
        ["js", "ts", "cjs", "mjs"].map((e) => `knexfile.${e}`).find((f) => source(root, f)) ??
        "knexfile.js";
      // Every environment's `connection` must be the variable: which one runs is not known here.
      const connections = [
        ...source(root, file).matchAll(/\bconnection\b["']?\s*:\s*([^,}\n]*)/gu),
      ];
      return connections.length > 0 && connections.every((one) => named.test(one[1] ?? ""))
        ? { urls }
        : unknown(file);
    }
    case "alembic": {
      const env = source(root, dir.replace(/versions$/u, "env.py"));
      if (named.test(env)) return { urls };
      const literal = /^\s*sqlalchemy\.url\s*=\s*(\S+)/mu.exec(source(root, "alembic.ini"))?.[1];
      if (!literal || literal.includes("%(") || literal.startsWith("driver:"))
        return unknown("alembic.ini");
      urls.push(literal);
      return /environ|getenv|set_main_option/u.test(env) ? unknown("env.py") : { urls };
    }
    case "rails": {
      const yml = source(root, "config/database.yml");
      if (yml === "") return { urls };
      const elsewhere = [...yml.matchAll(/^\s*(host|url)\s*:(.*)$/gmu)].some((line) =>
        line[1] === "host" ? !LOCAL.test((line[2] ?? "").trim()) : !named.test(line[2] ?? ""),
      );
      return !elsewhere && named.test(yml) ? { urls } : unknown("config/database.yml");
    }
    case "drizzle":
      return reads(...["ts", "js", "mjs", "cjs", "json"].map((e) => `drizzle.config.${e}`));
    case "typeorm":
      return reads(dataSource || "ormconfig.json");
    case "sequelize":
      return reads("config/config.json", "config/config.js", "config/database.js", ".sequelizerc");
    case "django":
      return reads(
        ...folders(root).flatMap((name) => [`${name}/settings.py`, `${name}/settings/base.py`]),
        "settings.py",
      );
    case "flyway": {
      const literal = /^\s*flyway\.url\s*=\s*(\S+)/mu.exec(source(root, "flyway.conf"))?.[1];
      if (!literal || literal.includes("${")) return unknown("flyway.conf");
      urls.push(literal.replace(/^jdbc:/u, ""));
      return { urls };
    }
    // These read DATABASE_URL themselves, whatever the settings name.
    case "diesel":
    case "sqlx":
      return variable === "DATABASE_URL" ? { urls } : unknown(kind);
    default:
      return { urls };
  }
}

/** Why a run may reach production: what the address shows, or that it cannot be told. */
export function judgeTarget(
  root: string,
  kind: string,
  det: { readonly dir: string; readonly source: string },
  target: Target | undefined,
  config: Configuration,
): string {
  const own = ownTargets(root, kind, det.dir, det.source, config);
  // Flyway never reads the env address.
  const fromEnv = target && kind !== "flyway" ? [target.url] : [];
  for (const url of [...fromEnv, ...own.urls]) {
    const reason = productionReason(url, config);
    if (reason !== "") return reason;
  }
  if (own.unknown !== undefined) return own.unknown;
  if (fromEnv.length + own.urls.length === 0)
    return `${config.urlVariable} is not set in ${config.envFiles.join(" or ")}, so the real target is unknown`;
  return "";
}
