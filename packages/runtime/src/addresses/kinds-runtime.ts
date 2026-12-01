import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { META_KINDS } from "../../../protocol/src/meta-address.ts";
import type { JobManager } from "../commands/jobs.ts";
import type { AddressKindSpec } from "./spec.ts";
import { AddressError, clipText, lineRange, listing, type AddressEntry } from "./types.ts";

const TAIL_BYTES = 4096;
const MAX_JOB_READ_BYTES = 256 * 1024;
export const MAX_ARTIFACT_BYTES = 256 * 1024;
const MAX_ARTIFACTS = 64;
const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/u;

export function jobsKind(jobs: JobManager): AddressKindSpec {
  return {
    kind: "jobs",
    summary: META_KINDS.jobs,
    backing: "live",
    selector: "lines",
    async list(run) {
      return jobs
        .list(run.sessionKey)
        .map((job) => ({ path: job.jobId, detail: `${job.status}  ${job.label}` }));
    },
    async read(run, address) {
      const [id] = address.path;
      if (id === undefined) return listing("jobs", await this.list(run));
      const job = jobs.get(run.sessionKey, id);
      if (job === undefined) throw new AddressError(`@jobs/${id}: no such job in this session`);
      const ranged = address.range !== undefined;
      const window = jobs.output(run.sessionKey, id, {
        offset: ranged ? 0 : Math.max(0, job.outputBytes - TAIL_BYTES),
        limit: ranged ? MAX_JOB_READ_BYTES : TAIL_BYTES,
      });
      const head = [
        `job ${id}: ${job.status}${job.exitCode === null ? "" : ` (exit ${job.exitCode})`}`,
        `command: ${job.label}`,
        `output: ${job.outputBytes} bytes${ranged ? "" : `, showing the last ${TAIL_BYTES}`}`,
        "",
      ];
      return `${head.join("\n")}${lineRange(window?.text ?? "", address.range)}`;
    },
    write: {
      performer: "handler",
      scope: "coordination",
      tier: "exec",
      maxBytes: 16,
      async handler(run, address, content) {
        const [id] = address.path;
        if (id === undefined) throw new AddressError("name the job: @jobs/<id>");
        if (content.trim() !== "stop")
          throw new AddressError('write "stop" to stop a job; nothing else can be written to one');
        if (jobs.get(run.sessionKey, id) === undefined)
          throw new AddressError(`@jobs/${id}: no such job in this session`);
        return jobs.cancel(run.sessionKey, id)
          ? `asked job ${id} to stop`
          : `job ${id} is not running`;
      },
    },
  };
}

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

/** `open` runs on first use, so a runtime that never saves an artifact creates no directory. */
export function createArtifactStore(open: () => string): ArtifactStore {
  let opened: string | undefined;
  const folder = (sessionKey: string): string => join((opened ??= open()), digest(sessionKey));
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
      const outputs = await run.outputs.list();
      return [...entries, ...outputs];
    },
    async read(run, address) {
      const [name] = address.path;
      if (name === undefined) return listing("out", await this.list(run));
      const text = store.read(run.sessionKey, name) ?? (await run.outputs.read(name));
      if (text === undefined) throw new AddressError(`@out/${name}: nothing saved under that name`);
      return clipText(lineRange(text, address.range), 64 * 1024);
    },
    locate(run, address) {
      const name = artifactName(address.path);
      return name !== undefined && ARTIFACT_NAME.test(name)
        ? store.locate(run.sessionKey, name)
        : undefined;
    },
    write: {
      performer: "located-file",
      scope: "sandbox",
      tier: "write",
      maxBytes: MAX_ARTIFACT_BYTES,
      validate(run, address, mode) {
        const name = artifactName(address.path);
        if (name === undefined) throw new AddressError("name the artifact: @out/<name>");
        store.check(run.sessionKey, name, mode);
      },
    },
  };
}
