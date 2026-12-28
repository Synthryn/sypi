import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  openJournal,
  type PrivateJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  acquirePrivateFileLock,
  PrivateFileBusyError,
  type PrivateFileLease,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import { silenceSqliteExperimentalWarning } from "../../../../packages/runtime/src/sqlite-warning.ts";
import { storageConfig } from "../config/domains/storage.ts";
import { sypiHome } from "../config/home.ts";
import { parseActivity } from "../features/home/activity.ts";
import { fileStorage } from "../features/ledger/file-storage.ts";
import { runtimeAlive } from "../runtime/attach.ts";
import { defaultStateDirectory } from "../runtime/open.ts";
import { runGc, type GcReport } from "./gc-run.ts";
import { setAsideNotice } from "../../../../packages/protocol/src/session-catalog.ts";
import {
  openSettings,
  processIo,
  splitFlags,
  whereFrom,
  WHERE_FLAGS,
  type Io,
} from "./shared-io.ts";
import { realPath } from "../../../../packages/protocol/src/real-path.ts";

const USAGE = `usage: sypi --gc [--apply]
Also: --config-file <file>, --workspace <dir>, --state-directory <dir>
`;

export function describe(report: GcReport, apply: boolean): string {
  const lines: string[] = [];
  const { originals, sessions } = report;
  if (originals === undefined) lines.push("stored files: skipped (gc.blobs is off)");
  else {
    lines.push(
      apply
        ? `stored files: removed ${originals.removed} of ${originals.eligible} past retention`
        : `stored files: ${originals.eligible} past retention`,
    );
    if (originals.unreadable > 0)
      lines.push(`stored files kept: ${originals.unreadable} with unreadable retention records`);
  }
  const { expired } = report;
  if (expired !== undefined)
    lines.push(
      apply
        ? `sessions: deleted ${expired.deleted} of ${expired.eligible} past the age limit`
        : `sessions: ${expired.eligible} past the age limit`,
    );
  if (expired?.setAside !== undefined) lines.push(setAsideNotice(expired.setAside));
  if (sessions === undefined) lines.push("sessions: skipped (gc.archive is off)");
  else
    lines.push(
      apply
        ? `sessions: archived ${sessions.archived} of ${sessions.eligible.length} untouched`
        : `sessions: ${sessions.eligible.length} untouched`,
    );
  if (!apply) lines.push("Nothing was deleted. Run `sypi --gc --apply` to remove them.");
  return `${lines.join("\n")}\n`;
}

/** `sypi --gc`: returns the exit code. Dry run unless `--apply`; pinned items and unfinished work are always kept. */
export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, ["--state-directory", ...WHERE_FLAGS], ["--apply"]);
  if (typeof parsed === "string" || parsed.positional.length > 0) {
    io.err(`sypi --gc: ${typeof parsed === "string" ? parsed : "takes no arguments"}\n${USAGE}`);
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
  const stateDirectory = realPath(given);
  if (runtimeAlive(stateDirectory)) {
    io.err(
      "sypi --gc: the SyPi runtime for this state directory is still running. Quit SyPi and wait for it to stop, then run again.\n",
    );
    return 1;
  }
  // Held for --apply so a launcher cannot start a runtime on the journal mid-clean.
  let lease: PrivateFileLease | undefined;
  if (apply) {
    try {
      lease = acquirePrivateFileLock(join(stateDirectory, "runtime-launch"));
    } catch (error) {
      if (!(error instanceof PrivateFileBusyError)) throw error;
      io.err("sypi --gc: SyPi is starting in this state directory. Try again in a moment.\n");
      return 1;
    }
    if (runtimeAlive(stateDirectory)) {
      lease.release();
      io.err(
        "sypi --gc: the SyPi runtime for this state directory is still running. Quit SyPi and wait for it to stop, then run again.\n",
      );
      return 1;
    }
  }
  try {
    const settings = openSettings(io, whereFrom(parsed.values));
    const storage = storageConfig((definition) => settings.get(definition));
    settings.close();
    const activity = parseActivity(
      fileStorage(join(sypiHome(io.env), "home-activity.json")).read(),
    );
    const report = await withJournal(stateDirectory, apply, (journal) =>
      runGc({ stateDirectory, storage, activity, now: Date.now(), apply }, journal),
    );
    io.out(describe(report, apply));
    if (apply) io.out(await compact(join(stateDirectory, "journal.sqlite")));
    return 0;
  } finally {
    lease?.release();
  }
}

const megabytes = (bytes: number): string => (bytes / 1_048_576).toFixed(1);

/** Gives the space of deleted rows back to the disk. */
async function compact(journal: string): Promise<string> {
  const before = statSync(journal).size;
  silenceSqliteExperimentalWarning();
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(journal);
  try {
    database.exec("VACUUM; PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    database.close();
  }
  return `journal: compacted from ${megabytes(before)} to ${megabytes(statSync(journal).size)} MB\n`;
}

/** A dry run reads a private copy: opening a journal recovers queued and unfinished work, which must not touch the real one. */
export async function withJournal<T>(
  stateDirectory: string,
  apply: boolean,
  body: (journal: PrivateJournal) => Promise<T>,
): Promise<T> {
  const source = join(stateDirectory, "journal.sqlite");
  const scratch = apply ? undefined : mkdtempSync(join(realPath(tmpdir()), "sypi-gc-"));
  if (scratch !== undefined && existsSync(source)) {
    copyFileSync(source, join(scratch, "journal.sqlite"));
    if (existsSync(`${source}-wal`))
      copyFileSync(`${source}-wal`, join(scratch, "journal.sqlite-wal"));
  }
  const journal = await openJournal(
    scratch === undefined ? source : join(scratch, "journal.sqlite"),
  );
  try {
    return await body(journal);
  } finally {
    await journal.close();
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
  }
}
