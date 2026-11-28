import type { Entry, State } from "./files.ts";

/** A migration a status output said something about, in the order it said it. */
export interface Mark {
  readonly id: string;
  readonly state: State;
}
export type Parser = (text: string, entries: readonly Entry[]) => Mark[];

const EXT = /\.(js|ts|cjs|mjs|sql|py|rb)$/u;
const digits = (text: string) => /\d{8,}/u.exec(text)?.[0];

/** The migration a name from a status output means: the same name, or the same timestamp. */
export function find(entries: readonly Entry[], key: string): Entry | undefined {
  const bare = key.replace(EXT, "").toLowerCase();
  const exact = entries.find((entry) => entry.id.replace(EXT, "").toLowerCase() === bare);
  if (exact) return exact;
  const stamp = digits(bare);
  return stamp === undefined ? undefined : entries.find((entry) => digits(entry.id) === stamp);
}

const marks = (entries: readonly Entry[], found: readonly [string, State][]): Mark[] =>
  found.flatMap(([key, state]) => {
    const entry = find(entries, key);
    return entry ? [{ id: entry.id, state }] : [];
  });

const all = (entries: readonly Entry[], state: State): Mark[] =>
  entries.map((entry) => ({ id: entry.id, state }));

/** `[X] name` and `[ ] name` lines, with an optional counter before the name (typeorm, diesel, django). */
const boxes: Parser = (text, entries) =>
  marks(
    entries,
    [...text.matchAll(/^\s*\[([X ])\]\s+(?:\d+\s+)?(\S+)/gimu)].map(
      (m) => [m[2] ?? "", m[1]?.toUpperCase() === "X" ? "applied" : "pending"] as [string, State],
    ),
  );

/** Prisma: everything is applied unless it lists the ones that are not. */
const prisma: Parser = (text, entries) => {
  if (/schema is up to date/iu.test(text)) return all(entries, "applied");
  const at = text.search(/have not yet been applied/iu);
  if (at < 0) return [];
  const pending = text
    .slice(at)
    .split(/\r?\n/u)
    .slice(1)
    .reduce<{ names: string[]; done: boolean }>(
      (state, line) => {
        if (state.done) return state;
        const name = line.trim();
        if (name === "") return state.names.length > 0 ? { ...state, done: true } : state;
        return /^[\w-]+$/u.test(name)
          ? { names: [...state.names, name], done: false }
          : { ...state, done: true };
      },
      { names: [], done: false },
    ).names;
  const listed = new Set(pending.flatMap((name) => find(entries, name)?.id ?? []));
  return entries.map((entry) => ({
    id: entry.id,
    state: listed.has(entry.id) ? "pending" : "applied",
  }));
};

/** Knex: a "Found N Completed" section and a "Found N Pending" section, a name a line. */
const knex: Parser = (text, entries) => {
  let section: State | undefined;
  const found: [string, State][] = [];
  for (const line of text.split(/\r?\n/u)) {
    const heading = /^Found \d+ (Completed|Pending)/iu.exec(line);
    if (heading) section = heading[1]?.toLowerCase() === "completed" ? "applied" : "pending";
    else if (section && /^\S+\.\w+$/u.test(line.trim())) found.push([line.trim(), section]);
  }
  return marks(entries, found);
};

const sequelize: Parser = (text, entries) =>
  marks(
    entries,
    [...text.matchAll(/^(up|down)\s+(\S+)/gimu)].map(
      (m) => [m[2] ?? "", m[1]?.toLowerCase() === "up" ? "applied" : "pending"] as [string, State],
    ),
  );

/** Alembic history lists newest first and tags the current revision: it and the older ones are applied. */
const alembic: Parser = (text, entries) => {
  const lines = text.split(/\r?\n/u).flatMap((line) => {
    const m = /^\s*(?:[\w<>]+\s*)?->\s*([0-9a-z]+)(.*)$/iu.exec(line);
    return m ? [{ id: m[1] ?? "", current: /\(current\)/iu.test(m[2] ?? "") }] : [];
  });
  if (lines.length === 0) return [];
  let reached = false;
  const state = new Map<string, State>();
  for (const line of lines) {
    reached ||= line.current;
    state.set(line.id, reached ? "applied" : "pending");
  }
  return entries.flatMap((entry) => {
    const one = state.get(entry.id);
    return one ? [{ id: entry.id, state: one }] : [];
  });
};

/** Goose: `Applied At  Migration` rows, a date or `Pending`, then `-- name.sql`. */
const goose: Parser = (text, entries) =>
  marks(
    entries,
    [...text.matchAll(/(Pending|\b\w{3} \w{3}\s+\d+[^-\n]*?)\s+--\s+(\S+\.sql)/gu)].map(
      (m) => [m[2] ?? "", m[1] === "Pending" ? "pending" : "applied"] as [string, State],
    ),
  );

/** golang-migrate prints the current version (and `(dirty)` after a failure); nothing newer has run. */
const golangMigrate: Parser = (text, entries) => {
  if (/no migration/iu.test(text)) return all(entries, "pending");
  const current = /^\s*(\d+)(\s+\(dirty\))?\s*$/mu.exec(text);
  if (!current) return [];
  const version = Number(current[1]);
  const failed = current[2] !== undefined;
  return entries.flatMap((entry) => {
    const at = Number(/^\d+/u.exec(entry.id)?.[0] ?? Number.NaN);
    if (Number.isNaN(at)) return [];
    const state: State = at > version ? "pending" : failed && at === version ? "failed" : "applied";
    return [{ id: entry.id, state }];
  });
};

/** sqlx: `20200101000000/installed name` and `/pending`. */
const sqlx: Parser = (text, entries) =>
  marks(
    entries,
    [...text.matchAll(/^\s*(\d+)\/(installed|pending)\b/gimu)].map(
      (m) =>
        [m[1] ?? "", m[2]?.toLowerCase() === "pending" ? "pending" : "applied"] as [string, State],
    ),
  );

/** Flyway's info table: a version cell and a state cell (Success, Pending, Failed ...). */
const flyway: Parser = (text, entries) =>
  text.split(/\r?\n/u).flatMap((line) => {
    const cells = line.split("|").map((cell) => cell.trim());
    const version = cells[2];
    if (cells.length < 6 || !/^[\d.]+$/u.test(version ?? "")) return [];
    const word = (
      cells.slice(3).find((cell) => /^(success|baseline|pending|fail)/iu.test(cell)) ?? ""
    ).toLowerCase();
    const state: State | undefined = /^(success|applied|baseline)/u.test(word)
      ? "applied"
      : /^(pending)/u.test(word)
        ? "pending"
        : /fail/u.test(word)
          ? "failed"
          : undefined;
    const entry = entries.find(
      (item) => /^[VU]([\d_.]+)__/u.exec(item.id)?.[1]?.replaceAll("_", ".") === version,
    );
    return state && entry ? [{ id: entry.id, state }] : [];
  });

/** Rails: `  up     20200101000000  Name` and `down`. */
const rails: Parser = (text, entries) =>
  marks(
    entries,
    [...text.matchAll(/^\s*(up|down)\s+(\d{8,})\b/gimu)].map(
      (m) => [m[2] ?? "", m[1]?.toLowerCase() === "up" ? "applied" : "pending"] as [string, State],
    ),
  );

export const PARSERS = {
  prisma,
  knex,
  typeorm: boxes,
  sequelize,
  alembic,
  django: boxes,
  diesel: boxes,
  goose,
  "golang-migrate": golangMigrate,
  sqlx,
  flyway,
  rails,
} as const;
