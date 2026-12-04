import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../packages/protocol/src/session-catalog.ts";
import { MODEL_ROLES } from "../../../../packages/protocol/src/model-controls.ts";
import { historyScope } from "../../../../packages/runtime/src/service/application/session-state.ts";
import { SETTINGS } from "../config/definitions.ts";
import { sypiHome } from "../config/home.ts";
import { defaultStateDirectory } from "../runtime/open.ts";
import { loadUserThemes } from "../theme/spec.ts";
import { builtinThemes } from "../theme/themes/builtin.ts";
import { withJournal } from "./gc.ts";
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

async function sessions(stateDirectory: string): Promise<string[]> {
  if (!existsSync(join(stateDirectory, "journal.sqlite"))) return [];
  const scope = historyScope(stateDirectory);
  return withJournal(stateDirectory, false, async (journal) => {
    const lines: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await journal.pageSessionCatalog(
        { ...scope, clientId: null },
        { ...DEFAULT_SESSION_CATALOG_QUERY, view: "active" },
        cursor,
      );
      for (const row of page.sessions) {
        lines.push(
          `${row.identity.sessionId}\t${(row.metadata.title ?? "").replaceAll(/\s+/gu, " ")}`,
        );
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return lines;
  });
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

/** `sypi --complete-values models|profiles|sessions|themes`: one value per line; nothing readable prints nothing. Always exits 0. */
export async function run(args: readonly string[]): Promise<number> {
  const kind = KINDS.find((candidate) => candidate === args[0]);
  if (kind === undefined) return 0;
  let lines: string[] = [];
  try {
    const flags = splitFlags(args.slice(1), ["--state-directory", ...WHERE_FLAGS], []);
    if (typeof flags !== "string") lines = await values(kind, flags.values);
  } catch {
    // An unreadable source offers nothing.
  }
  if (lines.length > 0) process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}
