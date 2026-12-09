import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Settings } from "./config.ts";
import { FRAME } from "./conversation.ts";
import { DEFAULT_PATH, detect, detectPlayer } from "./engine.ts";
import { endpoint, localEngineUrl } from "./local-url.ts";
import { environment, type Speaker } from "./speaker.ts";
import {
  chosenModel,
  cleanTranscript,
  detectRecorder,
  detectTranscriber,
  ffmpegInput,
  transcribePlan,
  type Recorder,
} from "./stt.ts";

/** The sentence that says what to install or change. */
export interface Problem {
  readonly problem: string;
}

/** 16 kHz mono 16-bit PCM as a WAV file body. */
export function wav(pcm: Int16Array): Buffer {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(16000, 24);
  head.writeUInt32LE(32000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

/** Cuts a byte stream of 16-bit little-endian samples into frames of FRAME samples. */
export function framer(onFrame: (frame: Int16Array) => void): (chunk: Buffer) => void {
  let rest: Buffer = Buffer.alloc(0);
  const bytes = FRAME * 2;
  return (chunk) => {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    while (rest.length >= bytes) {
      const frame = new Int16Array(FRAME);
      for (let at = 0; at < FRAME; at++) frame[at] = rest.readInt16LE(at * 2);
      onFrame(frame);
      rest = rest.subarray(bytes);
    }
  };
}

/** The recorder's arguments for an endless raw 16 kHz mono 16-bit stream on stdout. */
export function micArgs(recorder: Recorder, config: Pick<Settings, "dictationDevice">): string[] {
  const raw = ["-r", "16000", "-c", "1", "-b", "16", "-e", "signed-integer", "-t", "raw", "-"];
  if (recorder.kind === "sox")
    return recorder.path.endsWith("/rec") ? ["-q", ...raw] : ["-q", "-d", ...raw];
  const { format, input } = ffmpegInput(config.dictationDevice);
  return [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "error",
    "-f",
    format,
    "-i",
    input,
    "-ar",
    "16000",
    "-ac",
    "1",
    "-f",
    "s16le",
    "-",
  ];
}

export interface Mic {
  stop(): void;
}

/** Opens the microphone; frames go to `onFrame`, a failure or end to `onEnd`. */
export function openMic(
  config: Settings,
  onFrame: (frame: Int16Array) => void,
  onEnd: (why: string) => void,
  spawnProcess: typeof spawn = spawn,
): Mic | Problem {
  const recorder = detectRecorder(config);
  if ("problem" in recorder) return recorder;
  const child = spawnProcess(recorder.path, micArgs(recorder, config), {
    env: {
      ...environment(),
      ...(config.dictationDevice ? { AUDIODEV: config.dictationDevice } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const feed = framer(onFrame);
  let stderr = "";
  let stopped = false;
  child.stdout?.on("data", feed);
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-300);
  });
  child.on("error", (cause) => !stopped && onEnd(`${recorder.path}: ${cause.message}`));
  child.on("close", () => {
    if (!stopped) onEnd(stderr.trim().split("\n").at(-1) || "The microphone stopped.");
  });
  return {
    stop() {
      stopped = true;
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}

export type Transcribe = (pcm: Int16Array) => Promise<string>;

const BASE_TIMEOUT_MS = 60_000;

/** A request to a loopback server only: no redirects (one could leave the machine), bounded in time. */
async function local(url: URL, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.any([AbortSignal.timeout(BASE_TIMEOUT_MS), ...(signal ? [signal] : [])]),
  });
  if (!response.ok) throw new Error(`${url.host} answered ${response.status}`);
  return response;
}

/** Speech to text on this machine: a loopback OpenAI-compatible server, else the dictation program. */
export function transcriber(config: Settings): Transcribe | Problem {
  if (config.talkSttUrl) {
    const checked = localEngineUrl(config.talkSttUrl);
    if ("problem" in checked) return checked;
    const target = endpoint(checked.url, "audio/transcriptions");
    return async (pcm) => {
      const form = new FormData();
      form.set("file", new Blob([new Uint8Array(wav(pcm))], { type: "audio/wav" }), "speech.wav");
      form.set("model", config.talkSttModel);
      form.set("response_format", "json");
      if (config.dictationLanguage !== "auto")
        form.set("language", config.dictationLanguage.split(/[_-]/u)[0] ?? "");
      const answer = (await (await local(target, { method: "POST", body: form })).json()) as {
        text?: unknown;
      };
      return typeof answer.text === "string" ? cleanTranscript(answer.text) : "";
    };
  }
  const found = detectTranscriber(config);
  if ("problem" in found) return found;
  return (pcm) => {
    const folder = mkdtempSync(join(tmpdir(), "sypi-talk-"));
    const audio = join(folder, "speech.wav");
    writeFileSync(audio, wav(pcm));
    const argv = transcribePlan(found, {
      audio,
      model: chosenModel(config),
      language: config.dictationLanguage,
      folder,
    });
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const child = spawn(found.path, argv, {
      env: environment(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => (err = (err + chunk.toString("utf8")).slice(-300)));
    const timer = setTimeout(() => child.kill("SIGKILL"), BASE_TIMEOUT_MS);
    const done = () => {
      clearTimeout(timer);
      const written = join(folder, "speech.txt");
      const raw =
        found.kind === "faster-whisper" && existsSync(written)
          ? readFileSync(written, "utf8")
          : out;
      rmSync(folder, { recursive: true, force: true });
      return raw;
    };
    child.on("error", (cause) => {
      done();
      reject(cause);
    });
    child.on("close", (code) => {
      const raw = done();
      if (code === 0) resolve(cleanTranscript(raw));
      else
        reject(
          new Error(err.trim().split("\n").at(-1) || `The transcriber exited with code ${code}.`),
        );
    });
    return promise;
  };
}

/** What speaks sentences: queued one by one, cut off at once. */
export interface Voice {
  say(sentence: string): void;
  stop(): void;
  /** Called when the queue ran dry on its own. */
  onIdle: (() => void) | undefined;
  /** What it speaks with, for the panel. */
  readonly label: string;
}

/** A loopback OpenAI-compatible `/audio/speech` server plus a local player. */
export class ServerVoice implements Voice {
  onIdle: (() => void) | undefined;
  private queue: string[] = [];
  private running = false;
  private epoch = 0;
  private abort: AbortController | undefined;
  private child: ChildProcess | undefined;

  constructor(
    private readonly target: URL,
    private readonly config: Pick<Settings, "talkTtsModel" | "voice">,
    private readonly player: { path: string; args: readonly string[] },
    readonly label: string,
  ) {}

  say(sentence: string): void {
    this.queue.push(sentence);
    if (!this.running) void this.pump(this.epoch);
  }

  stop(): void {
    this.epoch++;
    this.queue = [];
    this.abort?.abort();
    if (this.child?.exitCode === null) this.child.kill("SIGKILL");
    this.running = false;
  }

  private async pump(epoch: number): Promise<void> {
    this.running = true;
    const folder = mkdtempSync(join(tmpdir(), "sypi-talk-"));
    try {
      for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) {
        const abort = (this.abort = new AbortController());
        const response = await local(
          this.target,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              model: this.config.talkTtsModel,
              input: next,
              voice: this.config.voice ?? "alloy",
              response_format: "wav",
            }),
          },
          abort.signal,
        );
        const audio = Buffer.from(await response.arrayBuffer());
        if (epoch !== this.epoch) return;
        const file = join(folder, "speech.wav");
        writeFileSync(file, audio);
        await new Promise<void>((resolve) => {
          const child = (this.child = spawn(this.player.path, [...this.player.args, file], {
            env: environment(),
            stdio: "ignore",
          }));
          child.on("error", () => resolve());
          child.on("close", () => resolve());
        });
        if (epoch !== this.epoch) return;
      }
      this.running = false;
      this.onIdle?.();
    } catch {
      // A cut-off request throws; a real failure ends the queue quietly, and the turn goes back to listening.
      if (epoch === this.epoch) {
        this.running = false;
        this.queue = [];
        this.onIdle?.();
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}

/** Wraps the shared Speaker so the conversation can cut it off without touching other speech. */
class LocalVoice implements Voice {
  constructor(
    private readonly speaker: Speaker,
    private readonly config: Settings,
    private readonly engine: Parameters<Speaker["speak"]>[0]["engine"],
    readonly label: string,
  ) {}
  get onIdle() {
    return this.speaker.onIdle;
  }
  set onIdle(value: (() => void) | undefined) {
    this.speaker.onIdle = value;
  }
  say(sentence: string): void {
    this.speaker.speak(
      {
        engine: this.engine,
        voice: this.config.voice,
        rate: this.config.rate,
        text: sentence,
        model: this.config.speechModel,
      },
      "queue",
    );
    // A sentence that could not even start leaves nothing to finish: report idle.
    if (!this.speaker.status.speaking) this.speaker.onIdle?.();
  }
  stop(): void {
    this.speaker.stop();
  }
}

/** Text to speech on this machine: a loopback server, else the read-aloud engine. */
export function speech(config: Settings, speaker: Speaker): Voice | Problem {
  if (config.talkTtsUrl) {
    const checked = localEngineUrl(config.talkTtsUrl);
    if ("problem" in checked) return checked;
    const player = detectPlayer(
      [process.env["PATH"], DEFAULT_PATH].filter(Boolean).join(delimiter),
    );
    if (!player)
      return {
        problem:
          "A text-to-speech server needs a player: install afplay, paplay, aplay or sox play.",
      };
    return new ServerVoice(
      endpoint(checked.url, "audio/speech"),
      config,
      player,
      `local server ${checked.url.host}`,
    );
  }
  const engine = detect(config);
  if ("problem" in engine) return engine;
  return new LocalVoice(speaker, config, engine, `${engine.kind} (${engine.path})`);
}
