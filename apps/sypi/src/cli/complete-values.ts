import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_SESSION_CATALOG_QUERY,
  SESSION_CATALOG_PAGE_SIZE,
} from "../../../../packages/protocol/src/session-catalog.ts";
import { MODEL_ROLES } from "../../../../packages/protocol/src/model-controls.ts";
import { sessionCatalogCohort } from "../../../../packages/runtime/src/storage/journal/discovery.ts";
import {
  querySessionCatalog,
  type SessionCatalogPosition,
} from "../../../../packages/runtime/src/storage/session-catalog.ts";
import { silenceSqliteExperimentalWarning } from "../../../../packages/runtime/src/sqlite-warning.ts";
import { historyScope } from "../../../../packages/runtime/src/service/application/session-state.ts";
import { SETTINGS } from "../config/definitions.ts";
import { sypiHome } from "../config/home.ts";
import { defaultStateDirectory } from "../runtime/open.ts";
import { loadUserThemes } from "../theme/spec.ts";
import { builtinThemes } from "../theme/themes/builtin.ts";
import { openSettings, splitFlags, WHERE_FLAGS, whereFrom, type Where } from "./shared-io.ts";

const KINDS = ["models", "profiles", "sessions", "themes"] as const;
type Kind = (typeof KINDS)[number];

/** A setting's value as text, `""` when the settings cannot be read. */
function setting(id: string, where: Where): string {
  try {
    const definition = SETTINGS.get(id);
    const settings = openSettings({ env: process.env, cwd: process.cwd() }, where);
    const value = definition === undefined ? "" : String(settings.get(definition));
    settings.close();
    return value;
  } catch {
    return "";
  }
}

/** The active sessions of a journal opened read-only: nothing is copied, recovered or written. An unreadable journal throws. */
async function sessions(stateDirectory: string): Promise<string[]> {
  const file = join(stateDirectory, "journal.sqlite");
  if (!existsSync(file)) return [];
  silenceSqliteExperimentalWarning();
  const { DatabaseSync } = await import("node:sqlite");
  // Without a write-ahead log nothing is pending, and an immutable open creates no file. With one
  // a runtime is live and keeps its shared-memory file; a log without it needs a recovery this must not run.
  const logged = existsSync(`${file}-wal`);
  if (logged && !existsSync(`${file}-shm`)) return [];
  const database = new DatabaseSync(logged ? file : `${pathToFileURL(file).href}?immutable=1`, {
    readOnly: true,
    timeout: 200,
  });
  try {
    const scope = { ...historyScope(stateDirectory), clientId: null };
    const query = DEFAULT_SESSION_CATALOG_QUERY;
    const cohort = sessionCatalogCohort(database, scope, null);
    const lines: string[] = [];
    let position: SessionCatalogPosition | null = null;
    // One read transaction: every page sees the same catalog, as the runtime's own listing does.
    database.exec("BEGIN");
    for (;;) {
      const page = querySessionCatalog(database, scope, query, cohort, position);
      for (const row of page.sessions.slice(0, SESSION_CATALOG_PAGE_SIZE)) {
        lines.push(
          `${row.identity.sessionId}\t${(row.metadata.title ?? "").replaceAll(/\s+/gu, " ")}`,
        );
      }
      const last = page.sessions[SESSION_CATALOG_PAGE_SIZE - 1];
      if (page.sessions.length <= SESSION_CATALOG_PAGE_SIZE || last === undefined) return lines;
      position = {
        sequenceCut: page.sequenceCut,
        revision: page.revision,
        after: {
          pinned: last.metadata.pinned,
          sessionId: last.identity.sessionId,
          key: last.admissionSequence,
        },
      };
    }
  } finally {
    database.close();
  }
}

async function values(kind: Kind, flags: ReadonlyMap<string, string>): Promise<string[]> {
  const where = whereFrom(flags);
  const home = sypiHome(process.env);
  switch (kind) {
    case "models":
      return [
        ...MODEL_ROLES,
        ...setting("models.recent", where)
          .split(",")
          .map((key) => key.trim())
          .filter((key) => key !== ""),
      ];
    case "profiles": {
      const root = join(home, "config", "profiles");
      return existsSync(root)
        ? readdirSync(root, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .toSorted()
        : [];
    }
    case "themes": {
      const directory = setting("theme.directory", where) || join(home, "themes");
      return [...builtinThemes(), ...(await loadUserThemes(directory)).specs].map(
        (spec) => spec.id,
      );
    }
    case "sessions":
      return sessions(
        resolve(flags.get("--state-directory") ?? defaultStateDirectory(process.env)),
      );
  }
}

/** The shells pass a typed `~/dir` through literally: expand it as the shell would on running the line. */
const tildeExpanded = (flags: ReadonlyMap<string, string>): ReadonlyMap<string, string> =>
  new Map(
    [...flags].map(([flag, value]) => [
      flag,
      value === "~" ? homedir() : value.startsWith("~/") ? join(homedir(), value.slice(2)) : value,
    ]),
  );

/** `sypi --complete-values models|profiles|sessions|themes`: one value per line; nothing readable prints nothing. Always exits 0. */
export async function run(args: readonly string[]): Promise<number> {
  const kind = KINDS.find((candidate) => candidate === args[0]);
  if (kind === undefined) return 0;
  let lines: string[] = [];
  try {
    const flags = splitFlags(args.slice(1), ["--state-directory", ...WHERE_FLAGS], []);
    if (typeof flags !== "string") lines = await values(kind, tildeExpanded(flags.values));
  } catch {
    // An unreadable source offers nothing.
  }
  if (lines.length > 0) process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}
