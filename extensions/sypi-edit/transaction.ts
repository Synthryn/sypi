/**
 * Edit transaction: snapshot, verify, stage, commit, roll back.
 *
 * The guarantee, stated exactly. Per-file atomicity: every write lands by
 * same-directory rename over a fully written, fsynced staging file, so no
 * reader ever sees a partial file and a crash cannot corrupt one. NOT
 * cross-file atomicity: renames happen one after another, so a failure at file
 * three of five is undone by rolling the first two back - and if that rollback
 * itself fails, every stranded file is named with the path its original bytes
 * were dumped to. A crash between renames leaves a subset applied, uncorrupted.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

export type FailureCode =
  | "invalid-transaction"
  | "dangling-symlink"
  | "symlink-loop"
  | "not-a-regular-file"
  | "unreadable"
  | "concurrent-modification"
  | "stage-failed"
  | "commit-failed"
  | "rollback-failed";

export interface StrandedFile {
  path: string;
  /** Where the pre-edit bytes were written when the file could not be restored. */
  recovery: string;
}

/** Every abort path. `remedy` is the model-facing action, already in the message. */
export class EditTransactionError extends Error {
  readonly code: FailureCode;
  readonly remedy: string;
  readonly stranded: readonly StrandedFile[];

  constructor(
    code: FailureCode,
    what: string,
    remedy: string,
    stranded: readonly StrandedFile[] = [],
  ) {
    super(`${what} - ${remedy}`);
    this.name = "EditTransactionError";
    this.code = code;
    this.remedy = remedy;
    this.stranded = stranded;
  }
}

export interface Snapshot {
  /** The path as asked for, before symlink resolution. */
  requested: string;
  /** The regular file actually read and written. */
  resolved: string;
  text: string;
  /** sha256 of `text`; empty when the file did not exist. */
  sha: string;
  /** Permission bits to restore onto the staging file; undefined for a new file. */
  mode: number | undefined;
  existed: boolean;
  viaSymlink: boolean;
  /** >1 means rename will break the other names for this inode. */
  links: number;
  /** Identity and metadata captured with the bytes; content alone is not a lock. */
  device: number | undefined;
  inode: number | undefined;
  uid: number | undefined;
  gid: number | undefined;
  /** Rename replaces the inode, so a file owned by someone else changes owner. */
  foreignOwner: boolean;
}

/** One resolved outcome. `next: undefined` removes the file. */
export interface Change {
  resolved: string;
  next: string | undefined;
}

export interface CommitReport {
  created: string[];
  written: string[];
  removed: string[];
  /** Post-commit sha per path, for a later `expectSha`. */
  hashes: Record<string, string>;
  warnings: string[];
}

/**
 * The two operations that decide the commit's outcome, injectable so the
 * rollback and stranded-file paths are reachable in a test. Staging is not
 * injected - it must write real bytes for the guarantee to mean anything.
 */
export interface TxFs {
  rename(from: string, to: string): void;
  unlink(path: string): void;
  /** Test seam for directory durability after a namespace change. */
  syncDirectory?(path: string): void;
}

const nodeTxFs: TxFs = {
  rename: (from, to) => {
    renameSync(from, to);
  },
  unlink: (path) => {
    unlinkSync(path);
  },
};

export interface CommitOptions {
  /** Where pre-edit bytes are dumped if a rollback fails. Resolved only then. */
  recoveryDir: string;
  fs?: TxFs;
}

const STAGE_MARKER = "sypi-edit";

export function contentSha(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function errno(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : "";
}

/**
 * The real directory plus the name, so two spellings of one file resolve to one
 * `resolved` and a batch groups them as one target instead of committing twice
 * over the same bytes. The file itself is deliberately not resolved here - a
 * symlink is handled below, and a file that does not exist yet has no real path.
 */
function canonical(abs: string): string {
  try {
    return join(realpathSync(dirname(abs)), basename(abs));
  } catch {
    // The parent does not exist either: only a create reaches this, and nothing
    // can alias a path whose directory this call is about to make.
    return abs;
  }
}

/**
 * Read one target and everything the commit needs to know about it. A symlink
 * is written *through* rather than over: rename onto the link would replace the
 * link with a regular file, so the link is resolved first and the real file is
 * the one staged and renamed.
 */
export function snapshot(requested: string, cwd: string): Snapshot {
  const abs = canonical(isAbsolute(requested) ? requested : join(cwd, requested));
  let link;
  try {
    link = lstatSync(abs);
  } catch (error) {
    const code = errno(error);
    if (code !== "ENOENT") {
      throw new EditTransactionError(
        "unreadable",
        `edit ${requested}: cannot inspect the file (${code || "unknown"})`,
        "check permissions and the path",
      );
    }
    return {
      requested,
      resolved: abs,
      text: "",
      sha: "",
      mode: undefined,
      existed: false,
      viaSymlink: false,
      links: 1,
      device: undefined,
      inode: undefined,
      uid: undefined,
      gid: undefined,
      foreignOwner: false,
    };
  }

  const viaSymlink = link.isSymbolicLink();
  let resolved = abs;
  if (viaSymlink) {
    try {
      resolved = realpathSync(abs);
    } catch (error) {
      const code = errno(error);
      if (code === "ELOOP") {
        throw new EditTransactionError(
          "symlink-loop",
          `edit ${requested}: symlink points at itself`,
          "edit the real file by its own path",
        );
      }
      throw new EditTransactionError(
        "dangling-symlink",
        `edit ${requested}: symlink points at a file that does not exist`,
        "create the target first, or edit the real file by its own path",
      );
    }
  }

  const stats = statSync(resolved);
  if (!stats.isFile()) {
    throw new EditTransactionError(
      "not-a-regular-file",
      `edit ${requested}: not a regular file`,
      "pass the path of a file",
    );
  }

  let text: string;
  try {
    text = readFileSync(resolved, "utf8");
  } catch (error) {
    throw new EditTransactionError(
      "unreadable",
      `edit ${requested}: cannot read the file (${errno(error) || "unknown"})`,
      "check permissions and the path",
    );
  }

  return {
    requested,
    resolved,
    text,
    sha: contentSha(text),
    mode: stats.mode & 0o7777,
    existed: true,
    viaSymlink,
    links: stats.nlink,
    device: stats.dev,
    inode: stats.ino,
    uid: stats.uid,
    gid: stats.gid,
    foreignOwner: stats.uid !== (process.getuid?.() ?? stats.uid),
  };
}

function stagePath(target: string): string {
  const token = randomBytes(4).toString("hex");
  return join(dirname(target), `.${basename(target)}.${STAGE_MARKER}-${token}.tmp`);
}

/** Write the full contents to a sibling staging file and fsync it. */
interface StagedFile {
  temp: string;
  /** First directory this stage created, if the target parent was absent. */
  createdDir: string | undefined;
}

function cleanEmptyDirectories(targetDir: string, createdDir: string | undefined): void {
  if (createdDir === undefined) return;
  let dir = targetDir;
  for (;;) {
    try {
      rmdirSync(dir);
    } catch {
      return;
    }
    if (dir === createdDir) return;
    dir = dirname(dir);
  }
}

function discardStage(stagedFile: StagedFile): void {
  discard(stagedFile.temp);
  cleanEmptyDirectories(dirname(stagedFile.temp), stagedFile.createdDir);
}

type StageWrite = (fd: number, data: Uint8Array, offset: number, length: number) => number;

/**
 * `writeSync` is allowed to accept fewer bytes than requested. Keep writing
 * the UTF-8 buffer until staging has every byte, otherwise a successful rename
 * could publish truncated text.
 */
export function writeStagedBytes(fd: number, text: string, write: StageWrite): void {
  const data = Buffer.from(text, "utf8");
  let offset = 0;
  while (offset < data.length) {
    const remaining = data.length - offset;
    const written = write(fd, data, offset, remaining);
    if (!Number.isSafeInteger(written) || written <= 0 || written > remaining) {
      throw new Error("staging write did not make progress");
    }
    offset += written;
  }
}

function stage(target: string, text: string, mode: number | undefined): StagedFile {
  const temp = stagePath(target);
  const parent = dirname(target);
  const createdDir = mkdirSync(parent, { recursive: true }) ?? undefined;
  let fd: number | undefined;
  let complete = false;
  try {
    fd = openSync(temp, "wx");
    writeStagedBytes(fd, text, (descriptor, data, offset, length) =>
      writeSync(descriptor, data, offset, length),
    );
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    // Mode is restored explicitly rather than passed to openSync, which the
    // umask would mask off. A new file keeps the umask default on purpose.
    if (mode !== undefined) chmodSync(temp, mode);
    complete = true;
    return { temp, createdDir };
  } finally {
    try {
      if (fd !== undefined) closeSync(fd);
    } finally {
      if (!complete) discardStage({ temp, createdDir });
    }
  }
}

function syncDir(dir: string, fs: TxFs): void {
  if (fs.syncDirectory !== undefined) {
    fs.syncDirectory(dir);
    return;
  }
  let fd: number | undefined;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    // Directory fsync is not supported everywhere; durability falls back to the
    // OS default there rather than failing a commit that already succeeded.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function discard(temp: string): void {
  try {
    unlinkSync(temp);
  } catch {
    // A staging file already renamed into place, or removed by the sweep.
  }
}

/**
 * Re-read every source immediately before staging. A file that moved between
 * the snapshot and here was changed by something outside this call, and its
 * resolved anchors no longer describe it.
 */
function verifyUnchanged(snapshots: readonly Snapshot[]): void {
  for (const snap of snapshots) {
    if (!snap.existed) {
      let appeared = false;
      try {
        lstatSync(snap.resolved);
        appeared = true;
      } catch (error) {
        const code = errno(error);
        if (code !== "ENOENT" && code !== "ENOTDIR") {
          throw new EditTransactionError(
            "concurrent-modification",
            `edit ${snap.requested}: the target could not be inspected while this edit was being prepared`,
            "check permissions, read it, and retry",
          );
        }
      }
      if (appeared) {
        throw new EditTransactionError(
          "concurrent-modification",
          `edit ${snap.requested}: the file appeared while this edit was being prepared`,
          "read it and retry",
        );
      }
      continue;
    }
    let current: string;
    try {
      const currentStats = lstatSync(snap.resolved);
      if (!currentStats.isFile()) {
        throw new EditTransactionError(
          "concurrent-modification",
          `edit ${snap.requested}: the file was replaced while this edit was being prepared`,
          "re-read it and retry",
        );
      }
      if (
        currentStats.dev !== snap.device ||
        currentStats.ino !== snap.inode ||
        currentStats.nlink !== snap.links ||
        (currentStats.mode & 0o7777) !== snap.mode ||
        currentStats.uid !== snap.uid ||
        currentStats.gid !== snap.gid
      ) {
        throw new EditTransactionError(
          "concurrent-modification",
          `edit ${snap.requested}: the file identity or metadata changed while this edit was being prepared`,
          "re-read it and retry",
        );
      }
      current = readFileSync(snap.resolved, "utf8");
    } catch (error) {
      if (error instanceof EditTransactionError) throw error;
      throw new EditTransactionError(
        "concurrent-modification",
        `edit ${snap.requested}: the file was removed while this edit was being prepared`,
        "re-read it and retry",
      );
    }
    if (contentSha(current) !== snap.sha) {
      throw new EditTransactionError(
        "concurrent-modification",
        `edit ${snap.requested}: the file changed on disk while this edit was being prepared`,
        "re-read it and retry",
      );
    }
  }
}

interface Applied {
  snap: Snapshot;
  /** Bytes this transaction put at the target before a later commit failed. */
  next: string | undefined;
}

/**
 * Put the committed files back the way they were. Returns the files it could
 * not restore, each with the path its original bytes were dumped to; a created
 * file rolls back by removal, so it strands nothing.
 */
function displacedByAnotherWriter(entry: Applied): boolean {
  if (entry.next === undefined) {
    try {
      lstatSync(entry.snap.resolved);
      return true;
    } catch (error) {
      const code = errno(error);
      return code !== "ENOENT" && code !== "ENOTDIR";
    }
  }
  try {
    return contentSha(readFileSync(entry.snap.resolved, "utf8")) !== contentSha(entry.next);
  } catch {
    return true;
  }
}

function rollback(applied: readonly Applied[], recoveryDir: string, fs: TxFs): StrandedFile[] {
  const stranded: StrandedFile[] = [];
  for (const entry of applied.toReversed()) {
    const { snap } = entry;
    try {
      if (displacedByAnotherWriter(entry)) {
        stranded.push({
          path: snap.resolved,
          recovery: snap.existed
            ? dump(snap, recoveryDir)
            : "(no original bytes: another writer replaced this new file)",
        });
        continue;
      }
      if (!snap.existed) {
        fs.unlink(snap.resolved);
        continue;
      }
      let staged: StagedFile | undefined;
      try {
        staged = stage(snap.resolved, snap.text, snap.mode);
        fs.rename(staged.temp, snap.resolved);
        staged = undefined;
      } finally {
        if (staged !== undefined) discardStage(staged);
      }
    } catch {
      stranded.push({ path: snap.resolved, recovery: dump(snap, recoveryDir) });
    }
  }
  for (const dir of new Set(applied.map((entry) => dirname(entry.snap.resolved)))) {
    syncDir(dir, fs);
  }
  return stranded;
}

function dump(snap: Snapshot, recoveryDir: string): string {
  const target = join(recoveryDir, `${basename(snap.resolved)}.${snap.sha.slice(0, 8)}`);
  try {
    mkdirSync(recoveryDir, { recursive: true });
    writeFileSync(target, snap.text);
    return target;
  } catch {
    return "(bytes could not be written anywhere)";
  }
}

function warningsFor(snapshots: readonly Snapshot[]): string[] {
  const warnings: string[] = [];
  for (const snap of snapshots) {
    if (snap.viaSymlink) warnings.push(`${snap.requested} is a symlink - wrote ${snap.resolved}`);
    if (snap.links > 1) {
      warnings.push(
        `${snap.requested} had ${snap.links} hard links - the others keep the old file`,
      );
    }
    if (snap.foreignOwner) warnings.push(`${snap.requested} changed owner to this user`);
  }
  return warnings;
}

/** Reject a malformed internal plan before staging can touch any target. */
function validatePlan(snapshots: readonly Snapshot[], changes: readonly Change[]): void {
  const snapshotPaths = new Set<string>();
  for (const snap of snapshots) {
    if (snapshotPaths.has(snap.resolved)) {
      throw new EditTransactionError(
        "invalid-transaction",
        `edit ${snap.requested}: transaction has duplicate snapshots for one file`,
        "report this - the edit was not prepared correctly",
      );
    }
    snapshotPaths.add(snap.resolved);
  }

  const changePaths = new Set<string>();
  for (const change of changes) {
    if (changePaths.has(change.resolved)) {
      throw new EditTransactionError(
        "invalid-transaction",
        `edit ${change.resolved}: transaction has duplicate changes for one file`,
        "report this - the edit was not prepared correctly",
      );
    }
    changePaths.add(change.resolved);
    if (!snapshotPaths.has(change.resolved)) {
      throw new EditTransactionError(
        "invalid-transaction",
        `edit ${change.resolved}: transaction has no snapshot for this path`,
        "report this - the edit was not prepared correctly",
      );
    }
  }
}

/**
 * Stage every change, then rename them into place in order. Nothing is written
 * until every staging file exists, so a staging failure costs no disk state at
 * all; a rename failure rolls the earlier renames back.
 */
export function commit(
  snapshots: readonly Snapshot[],
  changes: readonly Change[],
  options: CommitOptions,
): CommitReport {
  const fs = options.fs ?? nodeTxFs;
  validatePlan(snapshots, changes);
  const byPath = new Map(snapshots.map((snap) => [snap.resolved, snap]));
  verifyUnchanged(snapshots);

  const staged: Array<{
    snap: Snapshot;
    stage: StagedFile | undefined;
    next: string | undefined;
  }> = [];
  try {
    for (const change of changes) {
      const snap = byPath.get(change.resolved);
      if (snap === undefined) throw new Error("validated transaction lost its snapshot");
      const stagedFile =
        change.next === undefined ? undefined : stage(snap.resolved, change.next, snap.mode);
      staged.push({ snap, stage: stagedFile, next: change.next });
    }
  } catch (error) {
    for (const entry of staged.toReversed())
      if (entry.stage !== undefined) discardStage(entry.stage);
    if (error instanceof EditTransactionError) throw error;
    throw new EditTransactionError(
      "stage-failed",
      `edit: could not prepare the write (${errno(error) || "unknown"})`,
      "check permissions on the target directory and retry",
    );
  }

  const applied: Applied[] = [];
  const report: CommitReport = {
    created: [],
    written: [],
    removed: [],
    hashes: {},
    warnings: warningsFor(snapshots),
  };

  try {
    for (const entry of staged) {
      if (entry.stage === undefined) {
        fs.unlink(entry.snap.resolved);
        applied.push({ snap: entry.snap, next: undefined });
        report.removed.push(entry.snap.requested);
        continue;
      }
      fs.rename(entry.stage.temp, entry.snap.resolved);
      applied.push({ snap: entry.snap, next: entry.next });
      if (entry.snap.existed) report.written.push(entry.snap.requested);
      else report.created.push(entry.snap.requested);
      report.hashes[entry.snap.requested] = contentSha(entry.next ?? "");
    }
  } catch (error) {
    for (const entry of staged) if (entry.stage !== undefined) discard(entry.stage.temp);
    const stranded = rollback(applied, options.recoveryDir, fs);
    for (const entry of staged.toReversed()) {
      if (entry.stage !== undefined)
        cleanEmptyDirectories(dirname(entry.stage.temp), entry.stage.createdDir);
    }
    if (stranded.length > 0) {
      const listing = stranded.map((f) => `${f.path} (originals: ${f.recovery})`).join(", ");
      throw new EditTransactionError(
        "rollback-failed",
        `edit: writing failed partway and ${stranded.length} file(s) could not be put back: ${listing}`,
        "restore them from the recovery copies before continuing",
        stranded,
      );
    }
    throw new EditTransactionError(
      "commit-failed",
      `edit: writing failed partway (${errno(error) || "unknown"}) and every file was put back`,
      "check permissions and disk space, then retry",
    );
  }

  for (const dir of new Set(applied.map((entry) => dirname(entry.snap.resolved)))) syncDir(dir, fs);
  return report;
}

/** True for a staging file this module left behind - what a crash sweep removes. */
export function isStagedLeftover(name: string): boolean {
  return name.startsWith(".") && name.includes(`.${STAGE_MARKER}-`) && name.endsWith(".tmp");
}
