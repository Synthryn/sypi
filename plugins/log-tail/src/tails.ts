import { basename } from "node:path";
import type { PluginHostEffectSpec } from "sypi/sdk/host";
import type { Configuration, Level } from "./config.ts";
import { CommandFollower, FileFollower, type Sink } from "./follow.ts";
import { continues, parseLine, redactor } from "./lines.ts";
import { clip, Refusal } from "./result.ts";

/** What the plugin tells the host about a job it registered (`plugin.job.update`). */
export interface JobReport {
  readonly jobId: string;
  readonly status?: "running" | "exited" | "failed" | "cancelled" | "timed_out";
  readonly exitCode?: number | null;
  readonly append?: string;
}
export type Notify = (report: JobReport) => void;

/** Output goes to the host in pieces this big or smaller (the host takes 8 KiB a report). */
const PIECE = 4000;
/** Raw characters looked at per line; the rest is dropped before parsing. */
const RAW_CHARS = 8000;
/** The buffer may grow this far past its limit before it is cut back (a cut copies the array). */
const SLACK = 256;
/** Followed things that have ended are dropped from the list once this many are listed. */
const LISTED = 16;

/** One line of a tail. */
export interface Line {
  /** Counts up from 1 over the life of the tail. */
  readonly n: number;
  readonly level: Level | "";
  readonly text: string;
  /** Which file the line came from (the command for a command). */
  readonly src: string;
}

/** A followed set of files, or a command, with the lines it has produced lately. */
export class Tail {
  readonly lines: Line[] = [];
  readonly marks = new Map<number, Line>();
  seq = 0;
  status: NonNullable<JobReport["status"]> = "running";
  readonly followers: { stop(): void }[] = [];
  /** Job output not yet sent, and the timer that sends it (set only while there is something to send). */
  pending = "";
  timer: NodeJS.Timeout | undefined;
  /** Reports before the host confirmed the registration wait here. */
  held: JobReport[] | "confirmed" | "off" = [];
  private last: Level | "" = "";
  private readonly hide: (line: string) => string;

  constructor(
    readonly id: string,
    readonly label: string,
    readonly kind: "file" | "command",
    /** What is followed, exactly (absolute paths, or the command): the same key is the same tail. */
    readonly key: string,
    readonly sources: readonly string[],
    private readonly config: Configuration,
    private readonly output: (tail: Tail, text: string) => void,
  ) {
    this.hide = config.redact ? redactor(config.redactPatterns) : (line) => line;
  }

  get ended(): boolean {
    return this.status !== "running";
  }

  add(raw: string, src: string): void {
    if (raw.trim() === "") return;
    const cut = raw.length > RAW_CHARS ? raw.slice(0, RAW_CHARS) : raw;
    const parsed = parseLine(this.hide(cut), this.config.prettyJson);
    const level = parsed.level === "" && continues(cut) ? this.last : parsed.level;
    if (!continues(cut)) this.last = level;
    const line: Line = {
      n: ++this.seq,
      level,
      text: clip(parsed.text, this.config.maxLineChars),
      src,
    };
    this.lines.push(line);
    if (this.lines.length > this.config.bufferLines + SLACK)
      this.lines.splice(0, this.lines.length - this.config.bufferLines);
    this.output(this, `${this.sources.length > 1 ? `[${src}] ` : ""}${line.text}\n`);
  }

  /** The line numbered `n`, from the buffer or the bookmarks. */
  find(n: number): Line | undefined {
    const first = this.lines[0]?.n ?? 0;
    return this.lines[n - first]?.n === n ? this.lines[n - first] : this.marks.get(n);
  }

  /** Lines `before` and `after` the numbered one that are still in the buffer. */
  around(n: number, before: number, after: number): Line[] {
    const first = this.lines[0]?.n ?? 0;
    const at = n - first;
    if (this.lines[at]?.n !== n) return [];
    return this.lines.slice(Math.max(0, at - before), at + after + 1);
  }
}

/** Followed logs and commands: each is registered with the host's Jobs tray while it runs. */
export class Tails {
  private readonly all = new Map<string, Tail>();
  private serial = 0;
  notify: Notify = () => undefined;

  constructor(private readonly flushMs = 250) {}

  list(): Tail[] {
    return [...this.all.values()];
  }

  get(id: string): Tail | undefined {
    return this.all.get(id);
  }

  running(): number {
    return this.list().filter((tail) => !tail.ended).length;
  }

  /** A tail by its id, its label or the name of one of its files. */
  find(name: string): Tail | undefined {
    return this.list().findLast(
      (tail) => tail.id === name || tail.label === name || tail.sources.includes(name),
    );
  }

  private create(
    label: string,
    kind: "file" | "command",
    key: string,
    sources: readonly string[],
    config: Configuration,
  ): Tail {
    for (const tail of this.list())
      if (this.all.size >= LISTED && tail.ended) this.all.delete(tail.id);
    const tail = new Tail(`t${++this.serial}`, label, kind, key, sources, config, (t, text) =>
      this.output(t, text),
    );
    if (!config.hostJobs) tail.held = "off";
    this.all.set(tail.id, tail);
    return tail;
  }

  private effect(tail: Tail): PluginHostEffectSpec {
    return {
      kind: "job.register",
      jobId: tail.id,
      title: `tail ${tail.label}`.slice(0, 128),
      stoppable: true,
    };
  }

  /** Follows these files; the returned effect registers the tail in the tray, `confirm` or `drop` follows the answer. */
  async startFiles(paths: readonly string[], config: Configuration) {
    const names = paths.map((path) => basename(path));
    const tail = this.create(names.join(" + "), "file", paths.join("\n"), names, config);
    try {
      for (const [at, path] of paths.entries()) {
        const sink: Sink = {
          line: (text) => tail.add(text, names[at] ?? path),
          note: (text) => tail.add(`── ${text}`, names[at] ?? path),
        };
        const follower = new FileFollower(path, sink, config.pollMs);
        tail.followers.push(follower);
        await follower.start(config.initialLines);
      }
    } catch (error) {
      this.drop(tail.id);
      throw new Refusal(`Cannot follow the file: ${(error as Error).message}`);
    }
    return { tail, effect: this.effect(tail) };
  }

  /** Follows a command's output. */
  startCommand(command: string, cwd: string, env: NodeJS.ProcessEnv, config: Configuration) {
    const tail = this.create(command, "command", command, [command], config);
    const sink: Sink = {
      line: (text) => tail.add(text, command),
      note: (text) => tail.add(`── ${text}`, command),
    };
    tail.followers.push(
      new CommandFollower(command, cwd, env, config.commandSeconds, sink, (status, code) =>
        this.finish(tail, status, code),
      ),
    );
    return { tail, effect: this.effect(tail) };
  }

  confirm(id: string): void {
    const tail = this.all.get(id);
    if (!tail || tail.held === "off") return;
    const held = tail.held;
    tail.held = "confirmed";
    if (Array.isArray(held)) for (const report of held) this.notify(report);
  }

  /** The host refused the registration or the start failed: nothing would show the output, so it is stopped. */
  drop(id: string): void {
    const tail = this.all.get(id);
    if (!tail) return;
    tail.status = "cancelled";
    tail.held = "off";
    for (const follower of tail.followers) follower.stop();
    clearTimeout(tail.timer);
    this.all.delete(id);
  }

  /** The person stopped it, in the tray or the panel. */
  stop(id: string): boolean {
    const tail = this.all.get(id);
    if (!tail || tail.ended) return false;
    if (tail.kind === "command") tail.followers[0]?.stop();
    else {
      for (const follower of tail.followers) follower.stop();
      this.finish(tail, "cancelled", null);
    }
    return true;
  }

  shutdown(): void {
    for (const tail of this.all.values()) {
      for (const follower of tail.followers) follower.stop();
      clearTimeout(tail.timer);
    }
  }

  private output(tail: Tail, text: string): void {
    if (tail.held === "off") return;
    tail.pending += text;
    tail.timer ??= setTimeout(() => this.flush(tail), this.flushMs);
    tail.timer.unref();
  }

  private flush(tail: Tail): void {
    clearTimeout(tail.timer);
    tail.timer = undefined;
    for (let at = 0; at < tail.pending.length; at += PIECE)
      this.send(tail, { jobId: tail.id, append: tail.pending.slice(at, at + PIECE) });
    tail.pending = "";
  }

  private finish(
    tail: Tail,
    status: NonNullable<JobReport["status"]>,
    exitCode: number | null,
  ): void {
    if (tail.ended) return;
    this.flush(tail);
    tail.status = status;
    this.send(tail, { jobId: tail.id, status, exitCode });
  }

  private send(tail: Tail, report: JobReport): void {
    if (tail.held === "off") return;
    if (Array.isArray(tail.held)) tail.held.push(report);
    else this.notify(report);
  }
}
