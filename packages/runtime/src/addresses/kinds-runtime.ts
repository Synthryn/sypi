import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { META_KINDS } from "../../../protocol/src/meta-address.ts";
import { readPrivateJson } from "../storage/private-files.ts";
import type { AddressKindSpec } from "./spec.ts";
import { AddressError, clipText, lineRange, listing, type AddressEntry } from "./types.ts";

export const MAX_ARTIFACT_BYTES = 256 * 1024;
const MAX_ARTIFACTS = 64;
const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/u;
/** `@out/<n>.log`: the n-th saved tool result of the run, paged with `:from-to`. */
const LOG = /^([1-9]\d{0,8})\.log$/u;

/** Text the model wrote for the session: one real file per name in the session's private folder. */
export interface ArtifactStore {
  list(sessionKey: string): readonly { readonly name: string; readonly bytes: number }[];
  read(sessionKey: string, name: string): string | undefined;
  /** Where the artifact is or would be; the session's private folder exists once this returns. */
  locate(sessionKey: string, name: string): string;
  /** Throws when `name` cannot be created or replaced now (bad name, exists on create, session full). */
  check(sessionKey: string, name: string, mode: "create" | "replace"): void;
}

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
      const value = readPrivateJson(old, MAX_ARTIFACT_BYTES * 2) as
        | { name?: unknown; text?: unknown }
        | undefined;
      if (
        typeof value?.name !== "string" ||
        typeof value.text !== "string" ||
        !ARTIFACT_NAME.test(value.name) ||
        Buffer.byteLength(value.text) > MAX_ARTIFACT_BYTES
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
  const names = (sessionKey: string): string[] => {
    try {
      return readdirSync(folder(sessionKey)).filter(
        (name) => ARTIFACT_NAME.test(name) && regular(join(folder(sessionKey), name)),
      );
    } catch {
      return [];
    }
  };
  return {
    list: (sessionKey) =>
      names(sessionKey).map((name) => ({
        name,
        bytes: regular(join(folder(sessionKey), name))?.size ?? 0,
      })),
    read(sessionKey, name) {
      const path = join(folder(sessionKey), name);
      const info = ARTIFACT_NAME.test(name) ? regular(path) : undefined;
      return info === undefined || info.size > MAX_ARTIFACT_BYTES
        ? undefined
        : readFileSync(path, "utf8");
    },
    locate(sessionKey, name) {
      mkdirSync(folder(sessionKey), { recursive: true, mode: 0o700 });
      return join(folder(sessionKey), name);
    },
    check(sessionKey, name, mode) {
      if (!ARTIFACT_NAME.test(name))
        throw new AddressError("an artifact name is letters, digits, . _ - up to 96 characters");
      const existing = names(sessionKey);
      const exists = existing.includes(name);
      if (mode === "create" && exists) throw new AddressError(`@out/${name} exists; use replace`);
      if (!exists && existing.length >= MAX_ARTIFACTS)
        throw new AddressError(`a session keeps ${MAX_ARTIFACTS} artifacts`);
    },
  };
}

/** The artifact name an `@out/<name>` address means, or undefined for the bare container. */
const artifactName = (path: readonly string[]): string | undefined =>
  path.length === 1 ? path[0] : undefined;

export function outKind(store: ArtifactStore): AddressKindSpec {
  return {
    kind: "out",
    summary: META_KINDS.out,
    backing: "file",
    selector: "lines",
    async list(run) {
      const entries: AddressEntry[] = store
        .list(run.sessionKey)
        .map((item) => ({ path: item.name, detail: `artifact, ${item.bytes} bytes` }));
      const logs = await run.outputs.logs?.();
      if (logs === undefined) return [...entries, ...(await run.outputs.list())];
      return [
        ...entries,
        ...logs.map(({ n, callId }) => ({
          path: `${n}.log`,
          detail: `saved result of tool call ${callId}`,
        })),
      ];
    },
    async read(run, address) {
      const [name] = address.path;
      if (name === undefined) return listing("out", await this.list(run));
      const log = LOG.exec(name);
      const text =
        store.read(run.sessionKey, name) ??
        (log === null ? await run.outputs.read(name) : await run.outputs.log?.(Number(log[1])));
      if (text === undefined) throw new AddressError(`@out/${name}: nothing saved under that name`);
      return clipText(lineRange(text, address.range), 64 * 1024);
    },
    locate(run, address) {
      const name = artifactName(address.path);
      if (name === undefined || !ARTIFACT_NAME.test(name)) return undefined;
      // A `<n>.log` that is no artifact is a saved result, which no file holds.
      return LOG.test(name) && !store.list(run.sessionKey).some((item) => item.name === name)
        ? undefined
        : store.locate(run.sessionKey, name);
    },
    write: {
      performer: "located-file",
      scope: "sandbox",
      tier: "write",
      maxBytes: MAX_ARTIFACT_BYTES,
      validate(run, address, mode) {
        const name = artifactName(address.path);
        if (name === undefined) throw new AddressError("name the artifact: @out/<name>");
        if (LOG.test(name))
          throw new AddressError(
            `@out/${name}: <n>.log names a saved tool result, not an artifact`,
          );
        store.check(run.sessionKey, name, mode);
      },
    },
  };
}
