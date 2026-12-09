import { statSync } from "node:fs";
import { basename, delimiter } from "node:path";
import type { Settings } from "./config.ts";
import { DEFAULT_PATH, onPath, runnable } from "./engine.ts";
import { discoverModels, expandHome } from "./models.ts";
import { fill, words } from "./template.ts";

type Problem = { readonly problem: string };
export type Recorder = { readonly kind: "sox" | "ffmpeg"; readonly path: string };
export type Transcriber =
  | { readonly kind: "whisper-cpp" | "faster-whisper"; readonly path: string }
  | { readonly kind: "custom"; readonly path: string; readonly words: readonly string[] };

const searchOf = (searchPath: string | undefined) =>
  [searchPath, DEFAULT_PATH].filter(Boolean).join(delimiter);

/** What to install, per platform, when nothing records or transcribes. Nothing is downloaded. */
export const RECORDER_HINT =
  "Install a recorder: sox (brew install sox / sudo apt install sox) or ffmpeg, or choose one with dictationRecorder.";
export const TRANSCRIBER_HINT =
  "Install whisper.cpp (whisper-cli) or whisper-ctranslate2 (faster-whisper) with a model file you downloaded yourself, or set dictationCommand. SyPi never downloads a model.";

/** The recorder to use: `rec`/`sox` first, then ffmpeg, unless the setting names one. */
export function detectRecorder(
  config: Pick<Settings, "dictationRecorder">,
  searchPath: string | undefined = process.env["PATH"],
): Recorder | Problem {
  const search = searchOf(searchPath);
  const options: readonly (readonly [string, Recorder["kind"]])[] = [
    ["rec", "sox"],
    ["sox", "sox"],
    ["ffmpeg", "ffmpeg"],
  ];
  for (const [name, kind] of options) {
    if (config.dictationRecorder !== "auto" && config.dictationRecorder !== kind) continue;
    const path = onPath(name, search);
    if (path) return { kind, path };
  }
  return {
    problem:
      config.dictationRecorder === "auto"
        ? `No recorder found. ${RECORDER_HINT}`
        : `${config.dictationRecorder} was not found. ${RECORDER_HINT}`,
  };
}

const PROGRAMS: Readonly<Record<"whisper-cpp" | "faster-whisper", readonly string[]>> = {
  "whisper-cpp": ["whisper-cli", "whisper-cpp"],
  "faster-whisper": ["whisper-ctranslate2"],
};

/** The model file to hand the transcriber: the setting, else the best one found. */
export function chosenModel(
  config: Pick<Settings, "dictationModel" | "modelFolder">,
): string | undefined {
  if (config.dictationModel !== undefined) return expandHome(config.dictationModel);
  return discoverModels("whisper", config.modelFolder)[0]?.path;
}

/** The program that turns a recording into text, or the sentence that says what is missing. */
export function detectTranscriber(
  config: Pick<Settings, "dictationTool" | "dictationCommand" | "dictationModel" | "modelFolder">,
  searchPath: string | undefined = process.env["PATH"],
): Transcriber | Problem {
  const search = searchOf(searchPath);
  const tool = config.dictationTool;
  if (tool === "custom" || (tool === "auto" && config.dictationCommand !== undefined)) {
    if (config.dictationCommand === undefined)
      return {
        problem: "dictationTool custom needs dictationCommand (a command template with {audio}).",
      };
    const [program = "", ...rest] = words(config.dictationCommand);
    const path = program.startsWith("/") ? program : onPath(program, search);
    return path !== undefined && runnable(path)
      ? { kind: "custom", path, words: rest }
      : { problem: `${program} is not an executable file (dictationCommand).` };
  }
  for (const kind of ["whisper-cpp", "faster-whisper"] as const) {
    if (tool !== "auto" && tool !== kind) continue;
    for (const name of PROGRAMS[kind]) {
      const path = onPath(name, search);
      if (!path) continue;
      const model = chosenModel(config);
      if (kind === "whisper-cpp" && (model === undefined || !isFile(model)))
        return {
          problem:
            model === undefined
              ? "whisper.cpp needs a model: put a ggml-*.bin file in ~/.cache/whisper (or another usual folder), or set dictationModel. SyPi never downloads one."
              : `${model} is not a file (dictationModel).`,
        };
      return { kind, path };
    }
  }
  return {
    problem:
      tool === "auto"
        ? `No speech-to-text program found. ${TRANSCRIBER_HINT}`
        : `${tool} was not found. ${TRANSCRIBER_HINT}`,
  };
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

export interface RecordPlan {
  readonly argv: readonly string[];
  /** Environment additions (sox reads its device from AUDIODEV). */
  readonly env: Readonly<Record<string, string>>;
  /** Whether the program itself ends on silence, or stderr must be watched for it. */
  readonly watchSilence: boolean;
}

/** `alsa:hw:1` picks the input format; a bare name uses the platform's own. */
export function ffmpegInput(device: string | undefined, platform: string = process.platform) {
  const forced = device !== undefined ? /^(alsa|pulse|avfoundation):(.+)$/u.exec(device) : null;
  const format = forced?.[1] ?? (platform === "darwin" ? "avfoundation" : "pulse");
  const raw = forced?.[2] ?? device ?? (platform === "darwin" ? "0" : "default");
  return { format, input: format === "avfoundation" && !raw.startsWith(":") ? `:${raw}` : raw };
}

/** Arguments for one mono 16 kHz WAV recording that ends by itself after `maxSeconds` (and on quiet, when asked). */
export function recordPlan(
  recorder: Recorder,
  config: Pick<
    Settings,
    "dictationStop" | "dictationSilence" | "dictationMaxSeconds" | "dictationDevice"
  >,
  out: string,
  platform: string = process.platform,
): RecordPlan {
  const silence = config.dictationStop === "silence";
  const max = config.dictationMaxSeconds;
  if (recorder.kind === "sox")
    return {
      argv: [
        ...(basename(recorder.path) === "sox" ? ["-d"] : []),
        "-q",
        "-r",
        "16000",
        "-c",
        "1",
        "-b",
        "16",
        out,
        "trim",
        "0",
        String(max),
        ...(silence
          ? ["silence", "1", "0.1", "3%", "1", String(config.dictationSilence), "3%"]
          : []),
      ],
      env: config.dictationDevice === undefined ? {} : { AUDIODEV: config.dictationDevice },
      watchSilence: false,
    };
  const { format, input } = ffmpegInput(config.dictationDevice, platform);
  return {
    argv: [
      "-hide_banner",
      "-nostdin",
      "-f",
      format,
      "-i",
      input,
      "-t",
      String(max),
      "-ar",
      "16000",
      "-ac",
      "1",
      ...(silence ? ["-af", `silencedetect=noise=-35dB:d=${config.dictationSilence}`] : []),
      "-y",
      out,
    ],
    env: {},
    watchSilence: silence,
  };
}

/**
 * ffmpeg reports quiet on stderr. The first `silence_end` means speech started; the next
 * `silence_start` is the pause that ends the recording.
 */
export class SilenceWatch {
  private heard = false;
  /** Feed stderr text; true once the speaker has paused after speaking. */
  feed(text: string): boolean {
    if (text.includes("silence_end")) this.heard = true;
    return (
      this.heard &&
      text.includes("silence_start") &&
      text.lastIndexOf("silence_start") > text.lastIndexOf("silence_end")
    );
  }
}

/** Arguments for transcribing `audio`; the transcript is printed on stdout (faster-whisper: written to `folder`). */
export function transcribePlan(
  tool: Transcriber,
  options: {
    readonly audio: string;
    readonly model: string | undefined;
    readonly language: string;
    readonly folder: string;
  },
): string[] {
  const { audio, model, language, folder } = options;
  const lang = language === "auto" ? undefined : language;
  if (tool.kind === "custom")
    return fill(tool.words, { audio, model, language: language === "auto" ? "auto" : language });
  if (tool.kind === "whisper-cpp")
    return ["-m", model ?? "", "-f", audio, "-l", lang?.split(/[_-]/u)[0] ?? "auto", "-nt", "-np"];
  return [
    audio,
    ...(model === undefined ? [] : ["--model", model]),
    ...(lang === undefined ? [] : ["--language", lang.split(/[_-]/u)[0] ?? lang]),
    "--output_format",
    "txt",
    "--output_dir",
    folder,
    "--verbose",
    "False",
  ];
}

/** Whisper's bracketed non-speech markers (`[BLANK_AUDIO]`, `[Music]`) and extra whitespace go. */
export const cleanTranscript = (raw: string): string =>
  raw
    .replace(/\[(?:BLANK_AUDIO|MUSIC|Music|Silence|SOUND|NOISE)[^\]]*\]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
