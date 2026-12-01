import { createHash } from "node:crypto";
import { join } from "node:path";
import type { JobManager } from "../commands/jobs.ts";
import {
  listPrivateJsonFiles,
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";
import {
  AddressError,
  clipText,
  lineRange,
  listing,
  type AddressEntry,
  type KindResolver,
} from "./types.ts";

const TAIL_BYTES = 4096;
const MAX_JOB_READ_BYTES = 256 * 1024;
export const MAX_ARTIFACT_BYTES = 256 * 1024;
const MAX_ARTIFACTS = 64;
const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/u;

export function jobsKind(jobs: JobManager): KindResolver {
  return {
    kind: "jobs",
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
    async write(run, address, content) {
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
  };
}

/** Text the model wrote for the session, kept in the private state area, one file per name. */
export interface ArtifactStore {
  list(sessionKey: string): readonly { readonly name: string; readonly bytes: number }[];
  read(sessionKey: string, name: string): string | undefined;
  write(sessionKey: string, name: string, text: string, mode: "create" | "replace"): void;
}

const digest = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 32);

/** `open` runs on first use, so a runtime that never saves an artifact creates no directory. */
export function createArtifactStore(open: () => string): ArtifactStore {
  let opened: string | undefined;
  const directory = (): string => (opened ??= open());
  const pathOf = (sessionKey: string, name: string): string =>
    join(directory(), `${digest(sessionKey)}.${digest(name)}.json`);
  const own = (sessionKey: string) =>
    listPrivateJsonFiles(directory())
      .filter((path) =>
        path
          .split(/[\\/]/u)
          .at(-1)
          ?.startsWith(`${digest(sessionKey)}.`),
      )
      .flatMap((path) => {
        const value = readPrivateJson(path, MAX_ARTIFACT_BYTES * 2) as
          | { name?: unknown; text?: unknown }
          | undefined;
        return typeof value?.name === "string" && typeof value.text === "string"
          ? [{ name: value.name, text: value.text }]
          : [];
      });
  return {
    list: (sessionKey) =>
      own(sessionKey).map(({ name, text }) => ({ name, bytes: Buffer.byteLength(text) })),
    read: (sessionKey, name) => own(sessionKey).find((item) => item.name === name)?.text,
    write(sessionKey, name, text, mode) {
      if (!ARTIFACT_NAME.test(name))
        throw new AddressError("an artifact name is letters, digits, . _ - up to 96 characters");
      if (Buffer.byteLength(text) > MAX_ARTIFACT_BYTES)
        throw new AddressError(`an artifact is at most ${MAX_ARTIFACT_BYTES} bytes`);
      const existing = own(sessionKey);
      const exists = existing.some((item) => item.name === name);
      if (mode === "create" && exists) throw new AddressError(`@out/${name} exists; use replace`);
      if (!exists && existing.length >= MAX_ARTIFACTS)
        throw new AddressError(`a session keeps ${MAX_ARTIFACTS} artifacts`);
      writePrivateJsonAtomic(pathOf(sessionKey, name), { name, text }, MAX_ARTIFACT_BYTES * 2);
    },
  };
}

export function outKind(store: ArtifactStore): KindResolver {
  return {
    kind: "out",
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
    async write(run, address, content, mode) {
      const [name] = address.path;
      if (name === undefined) throw new AddressError("name the artifact: @out/<name>");
      store.write(run.sessionKey, name, content, mode);
      return `wrote ${Buffer.byteLength(content)} bytes to @out/${name}`;
    },
  };
}
