import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Settings } from "./config.ts";
import {
  chosenModel,
  cleanTranscript,
  detectRecorder,
  detectTranscriber,
  recordPlan,
  SilenceWatch,
  transcribePlan,
  type Recorder,
  type Transcriber,
} from "./stt.ts";
import { environment } from "./speaker.ts";
import { ensureHelper, type HelperResult } from "./system-stt.ts";

export type Phase = "idle" | "preparing" | "recording" | "transcribing" | "done" | "failed";

export interface DictationStatus {
  readonly phase: Phase;
  /** The last transcript, kept until the next recording starts. */
  readonly text: string | undefined;
  /** Whether the transcript was not yet handed to the user. */
  readonly unseen: boolean;
  /** Why the last attempt failed. */
  readonly error: string | undefined;
  /** What is recording and transcribing, for the panel. */
  readonly using: string | undefined;
  /** The last transcript was sent to the session by `onTranscript`. */
  readonly sent: boolean;
}

type Spawn = (command: string, args: readonly string[], options: object) => ChildProcess;
type Run = {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

const TRANSCRIBE_MS = 180_000;
const OUTPUT_CAP = 1 << 20;
/** A WAV header alone is 44 bytes: anything this small holds no sound. */
const EMPTY_WAV = 64;

interface Session {
  readonly config: Settings;
  readonly folder: string;
  readonly audio: string;
  readonly recorder: Recorder;
  readonly transcriber: Transcriber | { readonly kind: "system"; readonly path: string };
  readonly done: Promise<void>;
  finished(): void;
  child: ChildProcess | undefined;
  recording: boolean;
}

/**
 * One dictation at a time (there is one microphone): record to a private WAV, transcribe it with
 * a program on this machine, keep the text, delete the audio. Children never outlive the plugin.
 */
export class Dictation {
  private session: Session | undefined;
  /** A start waiting for the speech helper to build; cancel() flips `cancelled` so it spawns nothing. */
  private starting: { cancelled: boolean } | undefined;
  private phase: Phase = "idle";
  private text: string | undefined;
  private error: string | undefined;
  private using: string | undefined;
  private unseen = false;
  private sent = false;
  /** Offered each finished transcript; true means it was sent on and needs no hand-over. */
  onTranscript: ((text: string, config: Settings) => boolean) | undefined;

  constructor(
    private readonly spawnProcess: Spawn = spawn,
    private readonly graceMs = 3000,
    private readonly dataFolder: string | undefined = process.env["SYPI_PLUGIN_DATA_DIR"],
    private readonly helper: typeof ensureHelper = ensureHelper,
  ) {}

  get status(): DictationStatus {
    return {
      phase: this.phase,
      text: this.text,
      unseen: this.unseen,
      error: this.error,
      using: this.using,
      sent: this.sent,
    };
  }

  /** Starts recording; a problem comes back as the sentence that says what to install or change. */
  async start(config: Settings): Promise<{ readonly problem: string } | undefined> {
    if (this.starting || this.phase === "recording" || this.phase === "transcribing")
      return {
        problem: "Already dictating; press Stop or run /dictate again.",
      };
    const recorder = detectRecorder(config);
    if ("problem" in recorder) return this.fail(recorder.problem);
    let transcriber: Session["transcriber"];
    if (config.dictationEngine === "system") {
      const token = { cancelled: false };
      this.starting = token;
      this.phase = "preparing";
      this.error = undefined;
      let helper: HelperResult;
      try {
        helper = await this.helper(this.dataFolder);
      } finally {
        if (this.starting === token) this.starting = undefined;
      }
      if (token.cancelled) return { problem: "Cancelled." };
      if ("problem" in helper) return this.fail(helper.problem);
      transcriber = { kind: "system", path: helper.path };
    } else {
      const found = detectTranscriber(config);
      if ("problem" in found) return this.fail(found.problem);
      transcriber = found;
    }
    const folder = mkdtempSync(join(tmpdir(), "sypi-dictation-"));
    const audio = join(folder, "speech.wav");
    const plan = recordPlan(recorder, config, audio);
    const gate = Promise.withResolvers<void>();
    const session: Session = {
      config,
      folder,
      audio,
      recorder,
      transcriber,
      done: gate.promise,
      finished: gate.resolve,
      child: undefined,
      recording: true,
    };
    this.session = session;
    this.text = undefined;
    this.unseen = false;
    this.sent = false;
    this.error = undefined;
    this.phase = "recording";
    this.using = `${basename(recorder.path)} → ${transcriber.kind === "system" ? "macOS speech recognition" : basename(transcriber.path)}`;
    const child = this.spawnProcess(recorder.path, plan.argv, {
      env: { ...environment(), ...plan.env },
      stdio: ["ignore", "ignore", "pipe"],
    });
    session.child = child;
    const watch = plan.watchSilence ? new SilenceWatch() : undefined;
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderr = (stderr + text).slice(-500);
      if (watch?.feed(text) && session.recording) this.halt(session);
    });
    child.on("error", (cause) => this.abort(session, `${recorder.path}: ${cause.message}`));
    child.on("close", () => {
      if (this.session !== session) {
        rmSync(session.folder, { recursive: true, force: true });
        return;
      }
      if (!session.recording) return;
      session.recording = false;
      const size = existsSync(audio) ? statSync(audio).size : 0;
      if (size <= EMPTY_WAV)
        this.abort(session, stderr.trim().split("\n").at(-1) || "The recorder produced no audio.");
      else void this.transcribe(session);
    });
    return undefined;
  }

  /** Ends the recording (press), waits for the transcript, and returns the status. */
  async finish(): Promise<DictationStatus> {
    const session = this.session;
    if (session?.recording) this.halt(session);
    if (session) await session.done;
    return this.status;
  }

  /** The transcript, marked as handed over. */
  claim(): string | undefined {
    this.unseen = false;
    return this.text;
  }

  /** Drops a recording or transcription in progress; whether there was one. */
  cancel(): boolean {
    if (this.starting) {
      this.starting.cancelled = true;
      this.starting = undefined;
      this.phase = "idle";
      return true;
    }
    const session = this.session;
    if (!session) return false;
    this.abort(session, undefined);
    this.phase = "idle";
    return true;
  }

  dispose(): void {
    this.cancel();
  }

  private fail(problem: string): { readonly problem: string } {
    this.phase = "failed";
    this.error = problem;
    return { problem };
  }

  /** Asks the recorder to finish the file; a stuck one is killed after the grace. */
  private halt(session: Session): void {
    const child = session.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGINT");
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, this.graceMs).unref();
  }

  private end(session: Session): void {
    session.recording = false;
    const child = session.child;
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    rmSync(session.folder, { recursive: true, force: true });
    if (this.session === session) this.session = undefined;
    session.finished();
  }

  private abort(session: Session, reason: string | undefined): void {
    if (this.session !== session) return;
    if (reason !== undefined) {
      this.phase = "failed";
      this.error = reason;
    }
    this.end(session);
  }

  private run(session: Session, path: string, argv: readonly string[]): Promise<Run> {
    const { promise, resolve } = Promise.withResolvers<Run>();
    const child = this.spawnProcess(path, argv, {
      env: environment(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    session.child = child;
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < OUTPUT_CAP) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-500);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), TRANSCRIBE_MS);
    child.on("error", (cause) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: cause.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    return promise;
  }

  private async transcribe(session: Session): Promise<void> {
    this.phase = "transcribing";
    const { config, transcriber, audio, folder } = session;
    try {
      const model = chosenModel(config);
      const language = config.dictationLanguage;
      const [path, argv] =
        transcriber.kind === "system"
          ? [transcriber.path, [audio, language.replace("_", "-")]]
          : [transcriber.path, transcribePlan(transcriber, { audio, model, language, folder })];
      const result = await this.run(session, path, argv);
      if (this.session !== session) return;
      if (result.code !== 0)
        return this.abort(
          session,
          result.stderr.trim().split("\n").at(-1) ||
            `The transcriber exited with code ${result.code}.`,
        );
      const written = join(folder, "speech.txt");
      const raw =
        transcriber.kind === "faster-whisper" && existsSync(written)
          ? readFileSync(written, "utf8")
          : result.stdout;
      const text = cleanTranscript(raw);
      if (text === "") return this.abort(session, "Nothing was heard.");
      this.text = text;
      this.sent = this.onTranscript?.(text, config) === true;
      this.unseen = !this.sent;
      this.phase = "done";
      this.end(session);
    } catch (cause) {
      this.abort(session, String(cause instanceof Error ? cause.message : cause));
    }
  }
}
