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

/** A workspace file; empty when there is none. */
function read(root: string, file: string): string {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch {
    return "";
  }
}

/** A workspace file without its comments. A comment opens a line or follows a space, unlike `://` or a glob. */
const source = (root: string, file: string): string =>
  read(root, file)
    .replaceAll(/(^|\s)\/\*[\s\S]*?\*\//gu, "$1")
    .replaceAll(/(^|\s)(?:#|\/\/).*$/gmu, "$1");

const ENV_READ =
  /(?:\bos\.)?(?:\bprocess\.env(?:\.(\w+)|\[["'`](\w+)["'`]\])|\b(?:env(?:\.\w+)?|getenv|environ(?:\.get)?)\s*[([]\s*["'](\w+)["'])|\buse_env_variable["']?\s*:\s*["'](\w+)["']/gu;
const ADDRESS_KEY =
  /(?:\b(url|uri|dsn|connection|connectionString)\b["']?\s*[:=](?!=)|\bsqlalchemy\.url["']\s*,|\bcreate_(?:async_)?engine\()\s*(?=([^,}\n]*))/gu;
const HOST_KEY = /\b(?:host|hostname|server)\b["']?\s*[:=](?!=)\s*(?=([^,}\n]*))/giu;
const SHORTHAND =
  /[{,]\s*(url|uri|dsn|connection|connectionString|host|hostname|server)\s*(?=[,}])/gu;

/**
 * The literal addresses in a settings file whose every connection is `variable` or such a literal;
 * undefined when one of them is anything else.
 * shortcut: text search, not a parse of each config language; anything it cannot follow asks.
 */
function literalAddresses(code: string, variable: string): string[] | undefined {
  const text = code.replaceAll(/\s*\n\s*(?=\?|\|\|)/gu, " ");
  const names = [...text.matchAll(ENV_READ)].map((one) => one[1] ?? one[2] ?? one[3] ?? one[4]);
  if (!names.includes(variable)) return undefined;
  if (names.some((name) => name !== variable && name !== "NODE_ENV")) return undefined;
  // An environment read by a computed name, and settings merged in from another file or value.
  if (/\bprocess\.env\b(?!\.\w|\[["'`])/u.test(text)) return undefined;
  if (/\.\.\.\s*[\w(]|(?:\brequire\(|\bfrom)\s*["']\.|\bimport\s+\*\s*$/mu.test(text))
    return undefined;
  const assigned = (key: string) =>
    new RegExp(
      `^\\s*(?:export\\s+)?(?:(?:const|let|var)\\s+)?${key}\\s*=\\s*(?!${key}\\b)`,
      "mu",
    ).test(text);
  if ([...text.matchAll(SHORTHAND)].some((one) => !assigned(one[1] ?? ""))) return undefined;
  for (const [, key, value = ""] of text.matchAll(ADDRESS_KEY)) {
    if (value.startsWith("{") || (key !== undefined && value.trim() === key && assigned(key)))
      continue;
    const rest = value
      .replaceAll(ENV_READ, "")
      .replaceAll(/\bconfig\.get_main_option\(["']sqlalchemy\.url["']/gu, "")
      .replaceAll(/"[^"]*"|'[^']*'|\bas string\b/gu, "");
    if (!/^[\s!?|()[\];]*$/u.test(rest)) return undefined;
  }
  for (const [, value = ""] of text.matchAll(HOST_KEY)) {
    const literal = /^(["'])(.*)\1[\s;)]*$/u.exec(value.trim())?.[2];
    if (literal === undefined || (literal !== "" && !LOCAL.test(literal))) return undefined;
  }
  const literals = [...text.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`]*/giu)].map((one) => one[0]);
  return literals.some((url) => /[{}%]/u.test(url)) ? undefined : literals;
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
  /** Every one of these files that exists has to connect to the variable. */
  const reads = (files: string[], part = (text: string) => text) => {
    const found = files.filter((file) => source(root, file).trim() !== "");
    if (found.length === 0) return unknown(files[0] ?? kind);
    for (const file of found) {
      const literals = literalAddresses(part(source(root, file)), variable);
      if (!literals) return unknown(file);
      urls.push(...literals);
    }
    return { urls };
  };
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
            (file) => envValue(read(root, file), name ?? "") ?? [],
          );
          if (found.length === 0)
            return { urls, unknown: `${schema} connects to ${name}, which no env file sets` };
          urls.push(...found);
        }
      }
      return { urls };
    }
    case "knex":
      return reads(["js", "ts", "cjs", "mjs"].map((e) => `knexfile.${e}`));
    case "alembic": {
      const file = dir.replace(/versions$/u, "env.py");
      const env = source(root, file);
      const literal = /^\s*sqlalchemy\.url\s*=\s*(\S+)/mu.exec(source(root, "alembic.ini"))?.[1];
      const usable = literal && !literal.includes("%(") && !literal.startsWith("driver:");
      if (usable) urls.push(literal);
      if (named.test(env)) return reads([file]);
      if (!usable) return unknown("alembic.ini");
      return /environ|getenv|set_main_option|create_(?:async_)?engine/u.test(env)
        ? unknown(file)
        : { urls };
    }
    case "rails": {
      const yml = source(root, "config/database.yml");
      if (yml === "") return { urls };
      const elsewhere = [...yml.matchAll(/^\s*(host|url)\s*:(.*)$/gmu)].some(
        ([, key, raw = ""]) => {
          const value = raw.trim().replaceAll(/^["']|["']$/gu, "");
          if (key === "host") return value.includes("<%") || !LOCAL.test(value);
          const names = [...value.matchAll(/\bENV(?:\.fetch)?\s*[([]\s*["'](\w+)["']/gu)];
          urls.push(...(value.match(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"']*/giu) ?? []));
          return names.length === 0 || names.some((one) => one[1] !== variable);
        },
      );
      return !elsewhere && named.test(yml) ? { urls } : unknown("config/database.yml");
    }
    case "drizzle":
      return reads(["ts", "js", "mjs", "cjs", "json"].map((e) => `drizzle.config.${e}`));
    case "typeorm":
      return reads([dataSource || "ormconfig.json"]);
    case "sequelize": {
      const files = ["config/config.json", "config/config.js", "config/database.js"];
      const rc = source(root, ".sequelizerc");
      const moved =
        /["']?\bconfig["']?\s*:/u.test(rc) &&
        !files.some((file) => read(root, file) !== "" && rc.includes(file.slice(7)));
      return moved ? unknown(".sequelizerc") : reads(files);
    }
    case "django":
      return reads(
        [
          ...folders(root).flatMap((name) => [`${name}/settings.py`, `${name}/settings/base.py`]),
          "settings.py",
        ],
        // Only the database block: the rest of the settings reads other variables and addresses.
        (text) =>
          [
            ...text.matchAll(/^[ \t]*DATABASES\b[\s\S]*?(?=^[A-Za-z_]|(?![\s\S]))/gmu),
            ...text.matchAll(/^.*\bimport\s+\*\s*$/gmu),
          ]
            .map((one) => one[0])
            .join("\n"),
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
