import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { detectEnvironment } from "@synthryn/sytui";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { repairDamagedJournal } from "../../../../packages/runtime/src/storage/journal/open.ts";
import { assertJournalSchemaVersion } from "../../../../packages/runtime/src/storage/journal/schema.ts";
import {
  acquirePrivateFileLock,
  lockOwnerState,
  PrivateFileBusyError,
  type PrivateFileLease,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import { runtimeIdFor } from "../../../../packages/runtime/src/storage/runtime-id.ts";
import { runtimeOwner } from "../runtime/attach.ts";
import { defaultStateDirectory } from "../runtime/open.ts";
import { silenceSqliteExperimentalWarning } from "../../../../packages/runtime/src/sqlite-warning.ts";
import { processIo, splitFlags, WHERE_FLAGS, type Io } from "./shared-io.ts";
import { realPath } from "../../../../packages/protocol/src/real-path.ts";

const USAGE = `usage: sypi --doctor [--fix]
Also: --config-file <file>, --workspace <dir>, --state-directory <dir>
`;

/** `sypi --doctor`: exit code 0 when nothing is wrong, 1 when something is. Changes nothing without `--fix`. */
export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, ["--state-directory", ...WHERE_FLAGS], ["--fix"]);
  if (typeof parsed === "string" || parsed.positional.length > 0) {
    io.err(
      `sypi --doctor: ${typeof parsed === "string" ? parsed : "takes no arguments"}\n${USAGE}`,
    );
    return 2;
  }
  io.out(terminal(io.env));
  const given = resolve(
    io.cwd,
    parsed.values.get("--state-directory") ?? defaultStateDirectory(io.env),
  );
  if (!existsSync(given)) {
    io.out("Nothing is stored yet.\n");
    return 0;
  }
  const state = realPath(given);
  io.out(`state folder: ${state}\n${sizes(state)}`);
  const running = runtimeOwner(state);
  if (running !== undefined) {
    io.out(
      `runtime: running (process ${running.pid})\nsessions: not checked while it runs; quit SyPi and run again\n`,
    );
    if (!parsed.on.has("--fix")) return 0;
    io.err("sypi --doctor: --fix changes nothing while the runtime is running.\n");
    return 1;
  }
  io.out(`runtime: not running\n${staleLocks(state)}`);
  const journal = join(state, "journal.sqlite");
  if (!existsSync(journal)) {
    io.out("journal: none yet\n");
    return 0;
  }
  let found = await inspect(state);
  if (parsed.on.has("--fix") && found.fixable) {
    const fixed = await repair(state, found.damaged);
    if (fixed !== undefined) {
      io.err(`sypi --doctor: ${fixed}\n`);
      return 1;
    }
    io.out("repaired; checking again\n");
    found = await inspect(state);
  }
  io.out(found.lines.map((line) => `${line}\n`).join(""));
  if (found.fixable) io.out("Run `sypi --doctor --fix` to repair.\n");
  return found.healthy ? 0 : 1;
}

/** What SyPi would draw with here, and what that was read from. The running interface also probes. */
function terminal(env: Readonly<Record<string, string | undefined>>): string {
  const { renderer, route } = detectEnvironment({ environment: env }).graphics;
  const [depth, why] = colorDepth(env);
  return `graphics: ${renderer.value}, route ${route.value} (${route.confidence}, from ${route.source})\ncolour depth: ${depth} (from ${why}; the environment.colorDepth setting can lower it)\n`;
}

// shortcut: mirrors how SyTUI reads these variables; take its own value once SyTUI publishes one.
function colorDepth(env: Readonly<Record<string, string | undefined>>): [string, string] {
  const term = env["TERM"]?.trim().toLowerCase() ?? "";
  const colorTerm = env["COLORTERM"]?.trim().toLowerCase() ?? "";
  if (env["NO_COLOR"]) return ["monochrome", "NO_COLOR"];
  if (["", "dumb", "truecolor", "24bit", "unknown"].includes(term))
    return ["monochrome", `TERM=${term}`];
  if (colorTerm === "truecolor" || colorTerm === "24bit")
    return ["truecolor", `COLORTERM=${colorTerm}`];
  return [term.includes("256color") ? "ansi256" : "ansi16", `TERM=${term}`];
}

/** Repairs under the launch lease, so no runtime starts on the journal meanwhile. */
async function repair(state: string, damaged: boolean): Promise<string | undefined> {
  let lease: PrivateFileLease;
  try {
    lease = acquirePrivateFileLock(join(state, "runtime-launch"));
  } catch (error) {
    if (!(error instanceof PrivateFileBusyError)) throw error;
    return "SyPi is starting in this state folder. Try again in a moment.";
  }
  try {
    if (runtimeOwner(state) !== undefined) return "the runtime started; nothing was changed.";
    const file = join(state, "journal.sqlite");
    if (damaged) await repairDamagedJournal(file);
    // Opening does the rest of the repairs a start does, after its own backup.
    await (await openJournal(file)).close();
    return undefined;
  } finally {
    lease.release();
  }
}

interface Finding {
  readonly lines: readonly string[];
  readonly healthy: boolean;
  readonly damaged: boolean;
  readonly fixable: boolean;
}

/** Reads a private copy: opening the journal itself would change it. */
async function inspect(state: string): Promise<Finding> {
  const source = join(state, "journal.sqlite");
  const scratch = mkdtempSync(join(realPath(tmpdir()), "sypi-doctor-"));
  const copy = join(scratch, "journal.sqlite");
  const lines: string[] = [];
  let database: DatabaseSync | undefined;
  try {
    copyFileSync(source, copy);
    if (existsSync(`${source}-wal`)) copyFileSync(`${source}-wal`, `${copy}-wal`);
    silenceSqliteExperimentalWarning();
    const { DatabaseSync } = await import("node:sqlite");
    database = new DatabaseSync(copy);
    const rows = database.prepare("PRAGMA integrity_check(20)").all();
    if (rows.length !== 1 || rows[0]?.["integrity_check"] !== "ok") return broken(lines);
    lines.push("integrity: ok");
    const format = database.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get();
    let version: number;
    try {
      version = assertJournalSchemaVersion(format?.["value"]);
    } catch (error) {
      lines.push(`schema: ${error instanceof Error ? error.message : String(error)}`);
      return { lines, healthy: false, damaged: false, fixable: false };
    }
    lines.push(`schema version: ${version}`);
    const running = count(
      database,
      "SELECT COUNT(*) AS n FROM journal_queue_v3 WHERE state = 'running'",
    );
    lines.push(`turns left running: ${running}`);
    const lost = count(
      database,
      "SELECT COUNT(DISTINCT session_id) AS n FROM journal_submissions WHERE runtime_id <> ?",
      runtimeIdFor(state),
    );
    lines.push(`sessions this folder cannot open: ${lost}`);
    return {
      lines,
      healthy: running === 0 && lost === 0,
      damaged: false,
      fixable: running > 0,
    };
  } catch (error) {
    if ((error as { errcode?: number }).errcode === undefined) throw error;
    return broken(lines);
  } finally {
    database?.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

function broken(lines: string[]): Finding {
  lines.push("integrity: the journal is damaged");
  return { lines, healthy: false, damaged: true, fixable: true };
}

/** 0 for a table an older schema does not have. */
function count(database: DatabaseSync, sql: string, ...values: string[]): number {
  try {
    return Number(database.prepare(sql).get(...values)?.["n"] ?? 0);
  } catch (error) {
    if (error instanceof Error && error.message.includes("no such table")) return 0;
    throw error;
  }
}

function bytesUnder(path: string): number {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return 0;
  if (!stat.isDirectory()) return stat.size;
  return readdirSync(path).reduce((total, name) => total + bytesUnder(join(path, name)), 0);
}

const megabytes = (bytes: number): string => `${(bytes / 1_048_576).toFixed(1)} MB`;

/** Largest areas first, then what is left on the disk. */
function sizes(state: string): string {
  const areas = readdirSync(state)
    .map((name) => ({ name, bytes: bytesUnder(join(state, name)) }))
    .toSorted((a, b) => b.bytes - a.bytes)
    .filter((area) => area.bytes >= 104_858)
    .map((area) => `  ${area.name}: ${megabytes(area.bytes)}\n`);
  const disk = statfsSync(state);
  return `stored: ${megabytes(bytesUnder(state))}\n${areas.join("")}free space: ${megabytes(disk.bavail * disk.bsize)}\n`;
}

/** Locks whose owner is gone. The next start clears them; they are only reported. */
function staleLocks(state: string): string {
  return readdirSync(state)
    .filter((name) => name.endsWith(".lock"))
    .map((name) => {
      try {
        const owner = JSON.parse(readFileSync(join(state, name), "utf8")) as {
          pid: number;
          startedAt?: unknown;
          start?: unknown;
        };
        return lockOwnerState(owner.pid, owner.startedAt, owner.start) === "dead"
          ? `stale lock: ${name} (the next start removes it)\n`
          : "";
      } catch {
        return `unreadable lock: ${name}\n`;
      }
    })
    .join("");
}
