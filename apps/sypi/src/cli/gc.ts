import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { storageConfig } from "../config/domains/storage.ts";
import { sypiHome } from "../config/home.ts";
import { parseActivity } from "../features/home/activity.ts";
import { fileStorage } from "../features/ledger/file-storage.ts";
import { runtimeAlive } from "../runtime/attach.ts";
import { defaultStateDirectory } from "../runtime/open.ts";
import { runGc, type GcReport } from "./gc-run.ts";
import {
  openSettings,
  processIo,
  splitFlags,
  whereFrom,
  WHERE_FLAGS,
  type Io,
} from "./shared-io.ts";

const USAGE = `usage: sypi gc [--apply]
Also: --config <file>, --workspace <dir>, --state-directory <dir>
`;

export function describe(report: GcReport, apply: boolean): string {
  const lines: string[] = [];
  const { originals, sessions } = report;
  if (originals === undefined) lines.push("stored files: skipped (gc.blobs is off)");
  else
    lines.push(
      apply
        ? `stored files: removed ${originals.removed} of ${originals.eligible} past retention`
        : `stored files: ${originals.eligible} past retention`,
    );
  if (sessions === undefined) lines.push("sessions: skipped (gc.archive is off)");
  else
    lines.push(
      apply
        ? `sessions: archived ${sessions.archived} of ${sessions.eligible.length} untouched`
        : `sessions: ${sessions.eligible.length} untouched`,
    );
  if (!apply) lines.push("Nothing was deleted. Run `sypi gc --apply` to remove them.");
  return `${lines.join("\n")}\n`;
}

/** `sypi gc`: returns the exit code. Dry run unless `--apply`; pinned items and unfinished work are always kept. */
export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, ["--state-directory", ...WHERE_FLAGS], ["--apply"]);
  if (typeof parsed === "string" || parsed.positional.length > 0) {
    io.err(`sypi gc: ${typeof parsed === "string" ? parsed : "takes no arguments"}\n${USAGE}`);
    return 2;
  }
  const apply = parsed.on.has("--apply");
  const given = resolve(
    io.cwd,
    parsed.values.get("--state-directory") ?? defaultStateDirectory(io.env),
  );
  if (!existsSync(join(given, "journal.sqlite"))) {
    io.out("Nothing is stored yet.\n");
    return 0;
  }
  const stateDirectory = realpathSync(given);
  if (apply && runtimeAlive(stateDirectory)) {
    io.err(
      "sypi gc: the SyPi runtime for this state directory is still running. Quit SyPi and wait for it to stop, then run again.\n",
    );
    return 1;
  }
  const settings = openSettings(io, whereFrom(parsed.values));
  const storage = storageConfig((definition) => settings.get(definition));
  settings.close();
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  try {
    const activity = parseActivity(
      fileStorage(join(sypiHome(io.env), "home-activity.json")).read(),
    );
    const report = await runGc(
      { stateDirectory, storage, activity, now: Date.now(), apply },
      journal,
    );
    io.out(describe(report, apply));
    return 0;
  } finally {
    await journal.close();
  }
}
