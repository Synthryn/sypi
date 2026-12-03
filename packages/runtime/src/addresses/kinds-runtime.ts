import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
  type Dirent,
  type Stats,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { META_KINDS } from "../../../protocol/src/meta-address.ts";
import { readPrivateJson } from "../storage/private-files.ts";
import type { AddressKindSpec } from "./spec.ts";
import {
  AddressError,
  clipText,
  lineRange,
  listing,
  type AddressEntry,
  type AddressRun,
} from "./types.ts";

/** Per file; a report, data set or build log fits, and a command cannot grow one without end. */
export const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;
/** Per session; a few hundred MiB of scratch is routine and bounded far below a disk. */
const MAX_SESSION_BYTES = 256 * 1024 * 1024;
const MAX_ARTIFACTS = 4096;
const MAX_DEPTH = 8;
/** What artifacts saved before the per-session folders could hold. */
const LEGACY_MAX_BYTES = 256 * 1024;
const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/u;
/** `@out/<n>.log`: the n-th saved tool result of the run, paged like any other text. */
const LOG = /^([1-9]\d{0,8})\.log$/u;

/** One entry of a scratch folder. */
export interface ArtifactRow {
  readonly name: string;
  readonly folder: boolean;
  readonly bytes: number;
}

/** Text the model wrote for the session: real files and folders in the session's private folder. */
export interface ArtifactStore {
  /** Every file below the session's folder as a `dir/file` path. */
  list(sessionKey: string): readonly { readonly name: string; readonly bytes: number }[];
  /** One level of a folder (the root for ""); undefined when `name` is no folder. */
  entries(sessionKey: string, name: string): readonly ArtifactRow[] | undefined;
  /** The file's text; undefined when there is none. Throws when a link leads out or the file is too big. */
  read(sessionKey: string, name: string): string | undefined;
  /** Where the file is or would be; the session's private folder exists once this returns. */
  locate(sessionKey: string, name: string): string;
  /**
   * Throws when `name` cannot be created or replaced now with `bytes` of text (bad name, a link on
   * the way, exists on create, a folder, session full); otherwise makes its folders.
   */
  check(sessionKey: string, name: string, mode: "create" | "replace", bytes: number): void;
  /** What the session's folder holds beyond its limits right now (a command wrote past them), else undefined. */
  overflow(sessionKey: string): string | undefined;
  /** The session's real scratch folder. */
  root(sessionKey: string): string;
}

/** A `/`-separated path of valid names, at most `MAX_DEPTH` deep; "" is the root. */
const isScratchName = (name: string): boolean => {
  const parts = name === "" ? [] : name.split("/");
  return parts.length <= MAX_DEPTH && parts.every((part) => ARTIFACT_NAME.test(part));
};

const digest = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 32);

/** The file's stat when `path` is a plain file (a symlink or folder is not one). */
function regular(path: string) {
  try {
    const info = lstatSync(path);
    return info.isFile() ? info : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Artifacts were once one `<session>.<name>.json` file each beside the session folders. Moves a
 * session's into its folder as plain files; a legacy file is removed only once its text is in the
 * folder, and one whose name is taken by different text stays where it is.
 */
function migrateLegacyArtifacts(base: string, sessionKey: string): void {
  const prefix = `${digest(sessionKey)}.`;
  let legacy: string[];
  try {
    legacy = readdirSync(base).filter((name) => name.startsWith(prefix) && name.endsWith(".json"));
  } catch {
    return;
  }
  for (const file of legacy) {
    const old = join(base, file);
    try {
      const value = readPrivateJson(old, LEGACY_MAX_BYTES * 2) as
        | { name?: unknown; text?: unknown }
        | undefined;
      if (
        typeof value?.name !== "string" ||
        typeof value.text !== "string" ||
        !ARTIFACT_NAME.test(value.name) ||
        Buffer.byteLength(value.text) > LEGACY_MAX_BYTES
      )
        continue;
      const directory = join(base, digest(sessionKey));
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const target = join(directory, value.name);
      if (regular(target) === undefined)
        writeFileSync(target, value.text, { mode: 0o600, flag: "wx" });
      else if (readFileSync(target, "utf8") !== value.text) continue;
      unlinkSync(old);
    } catch {
      // Left in place; the next start tries again.
    }
  }
}

const lstatOrUndefined = (path: string): Stats | undefined => {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
};

const linkRefused = (at: string): never => {
  throw new AddressError(`@out/${at}: a link inside the scratch folder; links are not followed`);
};

const byName = (a: { readonly name: string }, b: { readonly name: string }): number =>
  a.name < b.name ? -1 : 1;

/** `open` runs on first use, so a runtime that never saves an artifact creates no directory. */
export function createArtifactStore(open: () => string): ArtifactStore {
  let opened: string | undefined;
  const migrated = new Set<string>();
  const folder = (sessionKey: string): string => {
    const base = (opened ??= open());
    if (!migrated.has(sessionKey)) {
      migrated.add(sessionKey);
      migrateLegacyArtifacts(base, sessionKey);
    }
    return join(base, digest(sessionKey));
  };
  /**
   * Where `name` is (or would be) below the session's folder, and what is there. Refuses a bad name
   * and any link on the way (the folder itself included), so no path leaves the folder.
   */
  const resolve = (sessionKey: string, name: string) => {
    if (!isScratchName(name))
      throw new AddressError(
        `@out/${name}: each name is letters, digits, . _ - up to 96 characters (not starting with . _ -), at most ${MAX_DEPTH} folders deep`,
      );
    const parts = name === "" ? [] : name.split("/");
    const root = folder(sessionKey);
    let path = root;
    let info = lstatOrUndefined(root);
    for (const [at, part] of parts.entries()) {
      if (info?.isSymbolicLink()) linkRefused(parts.slice(0, at).join("/"));
      if (info === undefined) break;
      if (!info.isDirectory())
        throw new AddressError(`@out/${parts.slice(0, at).join("/")} is a file, not a folder`);
      path = join(path, part);
      info = lstatOrUndefined(path);
    }
    if (info?.isSymbolicLink()) linkRefused(name);
    const target = join(root, ...parts);
    if (info !== undefined) {
      const real = realpathSync(target);
      const base = realpathSync(root);
      if (real !== base && !real.startsWith(`${base}${sep}`))
        throw new AddressError(`@out/${name}: outside the scratch folder`);
    }
    return { target, info };
  };
  /** Every plain file below the folder, whatever its name, for counting; stops once past the file limit. */
  const walk = (sessionKey: string): { name: string; bytes: number }[] => {
    const found: { name: string; bytes: number }[] = [];
    const visit = (directory: string, prefix: string, depth: number): void => {
      let rows: Dirent[];
      try {
        rows = readdirSync(directory, { withFileTypes: true });
      } catch {
        return;
      }
      for (const row of rows) {
        if (found.length > MAX_ARTIFACTS) return;
        const path = join(directory, row.name);
        if (row.isFile()) found.push({ name: `${prefix}${row.name}`, bytes: lstatSync(path).size });
        else if (row.isDirectory() && depth < MAX_DEPTH)
          visit(path, `${prefix}${row.name}/`, depth + 1);
      }
    };
    visit(folder(sessionKey), "", 0);
    return found;
  };
  const overflow = (sessionKey: string): string | undefined => {
    const files = walk(sessionKey);
    if (files.length > MAX_ARTIFACTS)
      return `a session's scratch folder keeps ${MAX_ARTIFACTS} files`;
    const used = files.reduce((sum, file) => sum + file.bytes, 0);
    return used > MAX_SESSION_BYTES
      ? `a session's scratch folder holds ${MAX_SESSION_BYTES} bytes; ${used} are used`
      : undefined;
  };
  return {
    list: (sessionKey) =>
      walk(sessionKey)
        .filter((item) => isScratchName(item.name))
        .toSorted(byName),
    entries(sessionKey, name) {
      if (!isScratchName(name)) return undefined;
      const { target, info } = resolve(sessionKey, name);
      if (!info?.isDirectory()) return undefined;
      return readdirSync(target, { withFileTypes: true })
        .filter((row) => ARTIFACT_NAME.test(row.name) && (row.isFile() || row.isDirectory()))
        .map((row) => ({
          name: row.name,
          folder: row.isDirectory(),
          bytes: row.isFile() ? lstatSync(join(target, row.name)).size : 0,
        }))
        .toSorted(byName)
        .slice(0, MAX_ARTIFACTS);
    },
    read(sessionKey, name) {
      if (name === "" || !isScratchName(name)) return undefined;
      const { target, info } = resolve(sessionKey, name);
      if (!info?.isFile()) return undefined;
      if (info.size > MAX_ARTIFACT_BYTES)
        throw new AddressError(`@out/${name} is larger than ${MAX_ARTIFACT_BYTES} bytes`);
      return readFileSync(target, "utf8");
    },
    locate(sessionKey, name) {
      const { target } = resolve(sessionKey, name);
      mkdirSync(folder(sessionKey), { recursive: true, mode: 0o700 });
      return target;
    },
    check(sessionKey, name, mode, bytes) {
      const { target, info } = resolve(sessionKey, name);
      if (info !== undefined && !info.isFile())
        throw new AddressError(`@out/${name} is a folder; name a file in it`);
      if (info !== undefined && mode === "create")
        throw new AddressError(`@out/${name} exists; use replace`);
      const files = walk(sessionKey);
      if (info === undefined && files.length >= MAX_ARTIFACTS)
        throw new AddressError(
          `a session's scratch folder keeps ${MAX_ARTIFACTS} files; delete some first`,
        );
      const used = files.reduce((sum, file) => sum + file.bytes, 0);
      if (used - (info?.size ?? 0) + bytes > MAX_SESSION_BYTES)
        throw new AddressError(
          `a session's scratch folder holds ${MAX_SESSION_BYTES} bytes; ${used} are used`,
        );
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    },
    overflow,
    root: folder,
  };
}

/** The relative path an `@out/<dir>/<file>` address means; empty for the bare container. */
const scratchName = (path: readonly string[]): string =>
  path
    .flatMap((part) => part.split("/"))
    .filter((part) => part !== "")
    .join("/");

/** Saved tool results, shown beside the scratch files: `<n>.log` where the run numbers them. */
const savedResults = async (run: AddressRun): Promise<readonly AddressEntry[]> => {
  const logs = await run.outputs.logs?.();
  return logs === undefined
    ? run.outputs.list()
    : logs.map(({ n, callId }) => ({
        path: `${n}.log`,
        detail: `saved result of tool call ${callId}`,
      }));
};

export function outKind(store: ArtifactStore): AddressKindSpec {
  return {
    kind: "out",
    summary: META_KINDS.out,
    backing: "file",
    selector: "lines",
    async list(run) {
      const files: AddressEntry[] = store
        .list(run.sessionKey)
        .map((item) => ({ path: item.name, detail: `file, ${item.bytes} bytes` }));
      return [...files, ...(await savedResults(run))];
    },
    async read(run, address) {
      const name = scratchName(address.path);
      const folder = (rows: readonly ArtifactRow[] | undefined): AddressEntry[] =>
        (rows ?? []).map((row) => ({
          path: `${name === "" ? "" : `${name}/`}${row.name}${row.folder ? "/" : ""}`,
          detail: row.folder ? "folder" : `file, ${row.bytes} bytes`,
        }));
      if (name === "")
        return listing("out", [
          ...folder(store.entries(run.sessionKey, "")),
          ...(await savedResults(run)),
        ]);
      const log = LOG.exec(name);
      let text = store.read(run.sessionKey, name);
      if (text === undefined) {
        const rows = store.entries(run.sessionKey, name);
        if (rows !== undefined) return listing("out", folder(rows));
        text =
          log === null ? await run.outputs.read(name) : await run.outputs.log?.(Number(log[1]));
      }
      if (text === undefined) throw new AddressError(`@out/${name}: nothing saved under that name`);
      return clipText(lineRange(text, address.range), 64 * 1024);
    },
    locate(run, address) {
      const name = scratchName(address.path);
      if (name === "" || !isScratchName(name)) return undefined;
      // A `<n>.log` that is no scratch file is a saved result, which no file holds.
      return LOG.test(name) && !store.list(run.sessionKey).some((item) => item.name === name)
        ? undefined
        : store.locate(run.sessionKey, name);
    },
    write: {
      performer: "located-file",
      scope: "sandbox",
      tier: "write",
      maxBytes: MAX_ARTIFACT_BYTES,
      overflow: (run) => store.overflow(run.sessionKey),
      root: (run) => store.root(run.sessionKey),
      validate(run, address, mode, bytes) {
        const name = scratchName(address.path);
        if (name === "")
          throw new AddressError("name the file: @out/<name> or @out/<folder>/<name>");
        if (LOG.test(name))
          throw new AddressError(`@out/${name}: <n>.log names a saved tool result, not a file`);
        store.check(run.sessionKey, name, mode, bytes ?? 0);
      },
    },
  };
}
