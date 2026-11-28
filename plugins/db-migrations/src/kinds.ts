import { join } from "node:path";
import type { KindId } from "./config.ts";
import {
  alembicEntries,
  appEntries,
  exists,
  fileEntries,
  folderEntries,
  head,
  isDir,
  list,
  type Entry,
  type State,
} from "./files.ts";
import { PARSERS, type Parser } from "./parse.ts";

/** Where the database address goes in a command line; filled in only when it is spawned. */
export const URL_ARG = "$URL";

export interface Migration extends Entry {
  readonly state: State;
}
export interface Detection {
  /** The migrations folder, relative to the workspace. */
  readonly dir: string;
  /** A file the tool needs named on its command line (TypeORM's data source). */
  readonly source: string;
}

export interface Kind {
  readonly id: KindId;
  readonly label: string;
  detect(root: string): Detection | undefined;
  entries(root: string, det: Detection): Entry[];
  /** The program and its fixed leading arguments. */
  program(root: string, det: Detection): string[];
  /** The arguments that list the state of every migration; none when the tool has no such command. */
  status?(det: Detection): string[];
  parse?: Parser;
  up(det: Detection): string[];
  /** The arguments that undo the newest applied migration, or the reason it cannot be done. */
  down(det: Detection, migrations: readonly Migration[]): string[] | string;
  /** The arguments that write a new, empty migration, or the reason they cannot. */
  create(det: Detection, name: string): string[] | string;
  /** Extra environment the tool reads the database from. */
  env?(url: string): Record<string, string>;
  /** The status output lists migrations in the order they run (files sort by name otherwise). */
  readonly planOrder?: boolean;
}

const JS = /\.(js|ts|cjs|mjs)$/u;
const first = (root: string, names: readonly string[]) => names.find((name) => exists(root, name));
const pkg = (root: string, dependency: string) =>
  new RegExp(`"${dependency}"\\s*:`, "u").test(head(root, "package.json", 65536));
const cargo = (root: string, crate: string) =>
  new RegExp(`^\\s*${crate}\\b`, "mu").test(head(root, "Cargo.toml", 65536));
/** A local node tool when the project has it installed, else the bare name (found on PATH). */
const node = (root: string, bin: string) =>
  exists(root, `node_modules/.bin/${bin}`) ? join(root, "node_modules/.bin", bin) : bin;
const setting = (root: string, file: string, pattern: RegExp, fallback: string) =>
  pattern.exec(head(root, file))?.[1] ?? fallback;

const sqlDirs = ["migrations", "db/migrations", "sql/migrations", "database/migrations"];
const sqlIn = (root: string, test: (text: string, names: string[]) => boolean) =>
  sqlDirs.find((dir) => {
    const names = list(root, dir)
      .filter((entry) => !entry.dir && entry.name.endsWith(".sql"))
      .map((entry) => entry.name);
    return names.length > 0 && test(head(root, `${dir}/${names[0]}`), names);
  });
const refuse = (tool: string, what: string) => `${tool} has no way to ${what}.`;

const prisma: Kind = {
  id: "prisma",
  label: "Prisma Migrate",
  detect: (root) => {
    const schema = first(root, ["prisma/schema.prisma", "schema.prisma"]);
    return schema === undefined
      ? undefined
      : { dir: schema.replace(/schema\.prisma$/u, "migrations"), source: "" };
  },
  entries: (root, det) => folderEntries(root, det.dir, ["migration.sql"]),
  program: (root) => [node(root, "prisma")],
  status: () => ["migrate", "status"],
  parse: PARSERS.prisma,
  up: () => ["migrate", "deploy"],
  down: () => refuse("Prisma Migrate", "undo a migration (it has no down migrations)"),
  create: (_det, name) => ["migrate", "dev", "--create-only", "--name", name],
};

const drizzle: Kind = {
  id: "drizzle",
  label: "Drizzle Kit",
  detect: (root) => {
    const config = first(
      root,
      ["ts", "js", "mjs", "cjs", "json"].map((e) => `drizzle.config.${e}`),
    );
    return config === undefined
      ? undefined
      : {
          dir: setting(root, config, /\bout["']?\s*:\s*["']([^"']+)["']/u, "drizzle").replace(
            /^\.\//u,
            "",
          ),
          source: "",
        };
  },
  entries: (root, det) => fileEntries(root, det.dir, /^\d.*\.sql$/u),
  program: (root) => [node(root, "drizzle-kit")],
  up: () => ["migrate"],
  down: () => refuse("Drizzle Kit", "undo a migration"),
  create: (_det, name) => ["generate", "--name", name],
};

const knex: Kind = {
  id: "knex",
  label: "Knex",
  detect: (root) => {
    const file = first(
      root,
      ["js", "ts", "cjs", "mjs"].map((e) => `knexfile.${e}`),
    );
    return file === undefined
      ? undefined
      : {
          dir: setting(
            root,
            file,
            /\bdirectory["']?\s*:\s*["']([^"']+)["']/u,
            "migrations",
          ).replace(/^\.\//u, ""),
          source: "",
        };
  },
  entries: (root, det) => fileEntries(root, det.dir, JS),
  program: (root) => [node(root, "knex")],
  status: () => ["migrate:list"],
  parse: PARSERS.knex,
  up: () => ["migrate:latest"],
  down: () => ["migrate:rollback"],
  create: (_det, name) => ["migrate:make", name],
};

const typeorm: Kind = {
  id: "typeorm",
  label: "TypeORM",
  detect: (root) => {
    if (!pkg(root, "typeorm")) return undefined;
    const source = first(root, [
      "src/data-source.ts",
      "data-source.ts",
      "src/datasource.ts",
      "src/data-source.js",
      "data-source.js",
    ]);
    const glob =
      source === undefined
        ? undefined
        : /migrations["']?\s*:\s*\[\s*["']([^"'*]+)/u.exec(head(root, source))?.[1];
    return source === undefined && !exists(root, "ormconfig.json")
      ? undefined
      : { dir: (glob ?? "src/migrations").replace(/^\.?\/+|\/+$/gu, ""), source: source ?? "" };
  },
  entries: (root, det) => fileEntries(root, det.dir, /^\d.*\.(ts|js)$/u),
  program: (root, det) => [
    node(root, det.source.endsWith(".ts") ? "typeorm-ts-node-commonjs" : "typeorm"),
  ],
  status: (det) => ["migration:show", ...(det.source === "" ? [] : ["-d", det.source])],
  parse: PARSERS.typeorm,
  up: (det) => ["migration:run", ...(det.source === "" ? [] : ["-d", det.source])],
  down: (det) => ["migration:revert", ...(det.source === "" ? [] : ["-d", det.source])],
  create: (det, name) => ["migration:create", `${det.dir}/${name}`],
};

const sequelize: Kind = {
  id: "sequelize",
  label: "Sequelize",
  detect: (root) =>
    exists(root, ".sequelizerc") || pkg(root, "sequelize-cli")
      ? {
          dir:
            /migrations-path["']?\s*:\s*path\.resolve\(\s*__dirname\s*,\s*["']([^"']+)["']\s*(?:,\s*["']([^"']+)["'])?/u
              .exec(head(root, ".sequelizerc"))
              ?.slice(1)
              .filter(Boolean)
              .join("/") ?? "migrations",
          source: "",
        }
      : undefined,
  entries: (root, det) => fileEntries(root, det.dir, JS),
  program: (root) => [node(root, "sequelize")],
  status: () => ["db:migrate:status"],
  parse: PARSERS.sequelize,
  up: () => ["db:migrate"],
  down: () => ["db:migrate:undo"],
  create: (_det, name) => ["migration:generate", "--name", name],
};

const python = (root: string) => {
  const venv = [".venv/bin/python", "venv/bin/python"].find((rel) => exists(root, rel));
  return venv === undefined ? "python3" : join(root, venv);
};

const alembic: Kind = {
  id: "alembic",
  label: "Alembic",
  detect: (root) => {
    if (!exists(root, "alembic.ini")) return undefined;
    const where = setting(root, "alembic.ini", /^script_location\s*=\s*(\S+)/mu, "alembic");
    return {
      dir: `${where.replace(/%\(here\)s\/?/u, "").replace(/^\.\//u, "")}/versions`,
      source: "",
    };
  },
  entries: (root, det) => alembicEntries(root, det.dir),
  program: () => ["alembic"],
  status: () => ["history", "--indicate-current"],
  parse: PARSERS.alembic,
  up: () => ["upgrade", "head"],
  down: () => ["downgrade", "-1"],
  create: (_det, name) => ["revision", "-m", name],
};

const django: Kind = {
  id: "django",
  label: "Django",
  detect: (root) => (exists(root, "manage.py") ? { dir: "", source: "" } : undefined),
  entries: (root) => appEntries(root),
  program: (root) => [python(root), "manage.py"],
  status: () => ["showmigrations", "--plan"],
  parse: PARSERS.django,
  planOrder: true,
  up: () => ["migrate", "--no-input"],
  down: (_det, migrations) => {
    const last = migrations.findLast((one) => one.state === "applied");
    if (!last) return "Nothing is applied, so there is nothing to roll back.";
    const app = last.id.slice(0, last.id.indexOf("."));
    const before = migrations
      .filter((one) => one.id.startsWith(`${app}.`) && one.id < last.id)
      .at(-1);
    return ["migrate", "--no-input", app, before ? before.id.slice(app.length + 1) : "zero"];
  },
  create: (_det, name) => ["makemigrations", "--name", name],
};

const rails: Kind = {
  id: "rails",
  label: "Rails",
  detect: (root) =>
    isDir(root, "db/migrate") && (exists(root, "Gemfile") || exists(root, "bin/rails"))
      ? { dir: "db/migrate", source: "" }
      : undefined,
  entries: (root, det) => fileEntries(root, det.dir, /^\d.*\.rb$/u),
  program: (root) =>
    exists(root, "bin/rails") ? [join(root, "bin/rails")] : ["bundle", "exec", "rails"],
  status: () => ["db:migrate:status"],
  parse: PARSERS.rails,
  up: () => ["db:migrate"],
  down: () => ["db:rollback"],
  create: (_det, name) => ["generate", "migration", name],
};

const diesel: Kind = {
  id: "diesel",
  label: "Diesel",
  detect: (root) =>
    exists(root, "diesel.toml") || (cargo(root, "diesel") && isDir(root, "migrations"))
      ? {
          dir: setting(root, "diesel.toml", /^\s*dir\s*=\s*["']([^"']+)["']/mu, "migrations"),
          source: "",
        }
      : undefined,
  entries: (root, det) => folderEntries(root, det.dir, ["up.sql", "down.sql"]),
  program: () => ["diesel"],
  status: () => ["migration", "list"],
  parse: PARSERS.diesel,
  up: () => ["migration", "run"],
  down: () => ["migration", "revert"],
  create: (_det, name) => ["migration", "generate", name],
};

const sqlx: Kind = {
  id: "sqlx",
  label: "SQLx",
  detect: (root) =>
    cargo(root, "sqlx") && isDir(root, "migrations")
      ? { dir: "migrations", source: "" }
      : undefined,
  entries: (root, det) => fileEntries(root, det.dir, /^\d.*\.sql$/u),
  program: () => ["sqlx"],
  status: () => ["migrate", "info"],
  parse: PARSERS.sqlx,
  up: () => ["migrate", "run"],
  down: () => ["migrate", "revert"],
  create: (_det, name) => ["migrate", "add", name],
};

const flyway: Kind = {
  id: "flyway",
  label: "Flyway",
  detect: (root) => {
    const dir = ["sql", "db/migration", "src/main/resources/db/migration"].find((one) =>
      list(root, one).some((entry) => /^V[\w.]*__/u.test(entry.name)),
    );
    if (dir !== undefined) return { dir, source: "" };
    return exists(root, "flyway.conf") || exists(root, "flyway.toml")
      ? {
          dir: setting(root, "flyway.conf", /^flyway\.locations\s*=\s*filesystem:(\S+)/mu, "sql"),
          source: "",
        }
      : undefined;
  },
  entries: (root, det) => fileEntries(root, det.dir, /^[VUR][\w.]*__.*\.sql$/u),
  program: () => ["flyway"],
  status: () => ["info"],
  parse: PARSERS.flyway,
  up: () => ["migrate"],
  down: () => ["undo"],
  create: (det) =>
    `Flyway has no generator: add a file like ${det.dir}/V<next version>__<name>.sql yourself.`,
};

const DRIVERS: readonly [RegExp, string][] = [
  [/^postgres(ql)?:/iu, "postgres"],
  [/^(mysql|mariadb):/iu, "mysql"],
  [/^(sqlite3?|file):/iu, "sqlite3"],
  [/^(sqlserver|mssql):/iu, "mssql"],
  [/^clickhouse:/iu, "clickhouse"],
];

const goose: Kind = {
  id: "goose",
  label: "goose",
  detect: (root) => {
    const dir = sqlIn(root, (text) => /^--\s*\+goose\s+Up/imu.test(text));
    return dir === undefined ? undefined : { dir, source: "" };
  },
  entries: (root, det) => fileEntries(root, det.dir, /\.sql$/u),
  program: (_root, det) => ["goose", "-dir", det.dir],
  status: () => ["status"],
  parse: PARSERS.goose,
  up: () => ["up"],
  down: () => ["down"],
  create: (_det, name) => ["create", name, "sql"],
  env: (url) => ({
    GOOSE_DBSTRING: url,
    GOOSE_DRIVER: DRIVERS.find(([test]) => test.test(url))?.[1] ?? "postgres",
  }),
};

const golangMigrate: Kind = {
  id: "golang-migrate",
  label: "golang-migrate",
  detect: (root) => {
    const dir = sqlIn(root, (_text, names) =>
      names.some((name) => /^\d+_.*\.up\.sql$/u.test(name)),
    );
    return dir === undefined ? undefined : { dir, source: "" };
  },
  entries: (root, det) => fileEntries(root, det.dir, /\.sql$/u),
  program: () => ["migrate"],
  status: (det) => ["-path", det.dir, "-database", URL_ARG, "version"],
  parse: PARSERS["golang-migrate"],
  up: (det) => ["-path", det.dir, "-database", URL_ARG, "up"],
  down: (det) => ["-path", det.dir, "-database", URL_ARG, "down", "1"],
  create: (det, name) => ["create", "-ext", "sql", "-dir", det.dir, "-seq", name],
};

/** Detection order: tools with their own config file first, folders of plain SQL last. */
export const ALL: readonly Kind[] = [
  prisma,
  drizzle,
  knex,
  typeorm,
  sequelize,
  alembic,
  django,
  rails,
  diesel,
  sqlx,
  flyway,
  goose,
  golangMigrate,
];
export const kindOf = (id: string): Kind | undefined => ALL.find((kind) => kind.id === id);
