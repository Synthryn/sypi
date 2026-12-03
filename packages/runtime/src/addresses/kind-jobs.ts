import { META_KINDS } from "../../../protocol/src/meta-address.ts";
import type { JobManager } from "../commands/jobs.ts";
import type { JobStream } from "../commands/job-output.ts";
import type { AddressKindSpec } from "./spec.ts";
import { AddressError, lineRange, listing, type AddressEntry, type AddressRun } from "./types.ts";

const TAIL_BYTES = 4096;
const MAX_JOB_READ_BYTES = 256 * 1024;
/** The most text one `stdin` write carries. */
const MAX_INPUT_BYTES = 4096;
const STREAMS: readonly JobStream[] = ["stdout", "stderr"];

/** `@jobs/<id>/streams/stdout` may arrive as one `id/streams/stdout` segment from a listing. */
const parts = (path: readonly string[]): string[] => path.flatMap((part) => part.split("/"));

export function jobsKind(jobs: JobManager): AddressKindSpec {
  const own = (run: AddressRun, id: string) => {
    const job = jobs.get(run.sessionKey, id);
    if (job === undefined) throw new AddressError(`@jobs/${id}: no such job in this session`);
    return job;
  };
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
    async complete(run, prefix) {
      // Sub-entries are offered only once a job is named, so a bare `@jobs/` stays one row per job.
      const [id] = prefix.split("/");
      const base = await this.list(run);
      if (!prefix.includes("/") || id === undefined || !base.some((row) => row.path === id))
        return base.filter((entry) => entry.path.startsWith(prefix));
      const more: AddressEntry[] = [
        { path: `${id}/streams`, detail: "stdout and stderr apart" },
        ...STREAMS.map((name) => ({
          path: `${id}/streams/${name}`,
          detail: `what it wrote to ${name}`,
        })),
        { path: `${id}/mode`, detail: "session or detached: what happens when the run stops" },
        {
          path: `${id}/watch`,
          detail: "write a pattern: output lines matching it are sent to you",
        },
        ...(jobs.acceptsInput(run.sessionKey, id)
          ? [{ path: `${id}/stdin`, detail: "write text to send as input" }]
          : []),
        ...(jobs.closesInput(run.sessionKey, id)
          ? [{ path: `${id}/eof`, detail: "write anything to close its stdin" }]
          : []),
      ];
      return more.filter((entry) => entry.path.startsWith(prefix));
    },
    async read(run, address) {
      const [id, sub, which, extra] = parts(address.path);
      if (id === undefined) return listing("jobs", await this.list(run));
      const job = own(run, id);
      if (sub === "stdin" || sub === "eof" || sub === "watch")
        throw new AddressError(`@jobs/${id}/${sub} is write-only`);
      if (sub === "mode" && which === undefined)
        return `job ${id}: ${job.status}; lifetime ${jobs.detached(run.sessionKey, id) === true ? "detached (keeps running when the run stops; stops when the session ends)" : "session (stops when the run stops)"}\nwrite session or detached to @jobs/${id}/mode; persist (surviving a SyPi restart) is not supported`;
      if (sub !== undefined && (sub !== "streams" || extra !== undefined))
        throw new AddressError(
          `@jobs/${id}/${sub}: use @jobs/${id}/streams, @jobs/${id}/mode or @jobs/${id}/stdin`,
        );
      const stream = which as JobStream | undefined;
      if (stream !== undefined && !STREAMS.includes(stream))
        throw new AddressError(`@jobs/${id}/streams/${which}: use stdout or stderr`);
      const bytes = jobs.streamBytes(run.sessionKey, id);
      if (sub === "streams" && stream === undefined) {
        const split = (bytes?.stdout ?? 0) + (bytes?.stderr ?? 0) > 0;
        return [
          `job ${id}: ${job.status}`,
          ...STREAMS.map((name) => `@jobs/${id}/streams/${name}  ${bytes?.[name] ?? 0} bytes`),
          ...(split || job.outputBytes === 0
            ? []
            : [`this job does not tell its streams apart; read @jobs/${id}`]),
        ].join("\n");
      }
      const total = stream === undefined ? job.outputBytes : (bytes?.[stream] ?? 0);
      const ranged = address.range !== undefined;
      const window = jobs.output(
        run.sessionKey,
        id,
        {
          offset: ranged ? 0 : Math.max(0, total - TAIL_BYTES),
          limit: ranged ? MAX_JOB_READ_BYTES : TAIL_BYTES,
        },
        stream,
      );
      const head = [
        `job ${id}${stream === undefined ? "" : ` ${stream}`}: ${job.status}${job.exitCode === null ? "" : ` (exit ${job.exitCode})`}`,
        `command: ${job.label}`,
        `output: ${total} bytes${ranged ? "" : `, showing the last ${TAIL_BYTES}`}`,
        "",
      ];
      return `${head.join("\n")}${lineRange(window?.text ?? "", address.range)}`;
    },
    write: {
      performer: "handler",
      scope: "coordination",
      tier: "exec",
      maxBytes: MAX_INPUT_BYTES,
      async handler(run, address, content) {
        const [id, sub, extra] = parts(address.path);
        if (id === undefined) throw new AddressError("name the job: @jobs/<id>");
        own(run, id);
        if (sub === "eof" && extra === undefined) {
          const closed = jobs.closeInput(run.sessionKey, id);
          if (closed === "closed") return `closed stdin of job ${id}`;
          throw new AddressError(
            closed === "ended"
              ? `job ${id} is not running`
              : `job ${id} has no stdin to close; only a running interactive job does`,
          );
        }
        if (sub === "stdin" && extra === undefined) {
          const sent = jobs.sendInput(run.sessionKey, id, content);
          if (sent === "sent") return `sent ${Buffer.byteLength(content)} bytes to job ${id}`;
          throw new AddressError(
            sent === "ended"
              ? `job ${id} is not running`
              : `job ${id} takes no input; only a running service job does`,
          );
        }
        if (sub === "watch" && extra === undefined) {
          const refused = jobs.watch(run.sessionKey, id, content.trim());
          if (refused !== undefined) throw new AddressError(refused);
          return `job ${id}: output lines matching /${content.trim()}/ are sent to you while it runs, a few at a time`;
        }
        if (sub === "mode" && extra === undefined) {
          const mode = content.trim();
          if (mode === "persist")
            throw new AddressError(
              "persist is not supported: no job survives a SyPi restart; write session or detached",
            );
          if (mode !== "session" && mode !== "detached")
            throw new AddressError("write session, detached or persist (not supported)");
          if (!jobs.setDetached(run.sessionKey, id, mode === "detached"))
            throw new AddressError(`job ${id} is not running`);
          return mode === "detached"
            ? `job ${id} keeps running when the run stops; it still stops when the session ends`
            : `job ${id} stops when the run stops`;
        }
        if (sub !== undefined)
          throw new AddressError(
            `write to @jobs/${id} ("stop"), @jobs/${id}/mode, @jobs/${id}/watch, @jobs/${id}/stdin or @jobs/${id}/eof`,
          );
        if (content.trim() !== "stop")
          throw new AddressError('write "stop" to stop a job; nothing else can be written to one');
        return jobs.cancel(run.sessionKey, id)
          ? `asked job ${id} to stop`
          : `job ${id} is not running`;
      },
    },
  };
}
