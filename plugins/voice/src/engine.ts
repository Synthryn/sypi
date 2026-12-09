import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { ENGINE_KINDS, type EngineKind, type Settings } from "./config.ts";
import { expandHome } from "./models.ts";
import { fill, words } from "./template.ts";

/** Plugin processes get no inherited environment, so PATH is usually absent. */
export const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin";

export interface Engine {
  readonly kind: EngineKind;
  /** Absolute path of the program. */
  readonly path: string;
  /** Piper writes a WAV file; this program plays it. */
  readonly player?: { readonly path: string; readonly args: readonly string[] };
  /** Custom: the template's words after the program, still holding their placeholders. */
  readonly words?: readonly string[];
}

type Choice = Pick<Settings, "engine" | "command"> &
  Partial<Pick<Settings, "speechModel" | "speechCommand">>;

/** Programs tried in order per platform, with the argument convention each follows. */
const CANDIDATES: Readonly<Record<string, readonly (readonly [string, EngineKind])[]>> = {
  darwin: [["say", "say"]],
  linux: [
    ["espeak-ng", "espeak-ng"],
    ["espeak", "espeak-ng"],
    ["spd-say", "spd-say"],
  ],
};

export const INSTALL_HINT: Readonly<Record<string, string>> = {
  darwin:
    "macOS ships the say program; it was not found. Set command in the voice package settings to its path.",
  linux:
    "Install espeak-ng (for example sudo apt install espeak-ng) or speech-dispatcher (spd-say), or set command in the voice package settings. SyPi never downloads a speech model.",
};

export const runnable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

export const onPath = (name: string, search: string): string | undefined =>
  search
    .split(delimiter)
    .filter(Boolean)
    .map((directory) => join(directory, name))
    .find(runnable);

/**
 * The engine to speak with: the configured program, or the first system one on the search path.
 * Never installs anything; a missing engine comes back as the sentence that explains what to do.
 */
export function detect(
  config: Choice,
  platform: string = process.platform,
  searchPath: string | undefined = process.env["PATH"],
): Engine | { readonly problem: string } {
  const search = [searchPath, DEFAULT_PATH].filter(Boolean).join(delimiter);
  const known = CANDIDATES[platform] ?? [];
  if (config.engine === "piper" || config.engine === "custom")
    return detectModelEngine(config, config.engine, search);
  if (config.command !== undefined) {
    if (!runnable(config.command))
      return {
        problem: `${config.command} is not an executable file (voice package setting command).`,
      };
    const program = basename(config.command);
    const kind =
      config.engine !== "auto"
        ? config.engine
        : (known.find(([name]) => name === program)?.[1] ??
          ENGINE_KINDS.find((candidate) => candidate === program));
    return kind === undefined
      ? {
          problem: `Cannot tell which speech engine ${config.command} is; set engine to say, espeak-ng or spd-say.`,
        }
      : { kind, path: config.command };
  }
  const options =
    config.engine === "auto" ? known : known.filter(([, kind]) => kind === config.engine);
  for (const [name, kind] of options) {
    const path = onPath(name, search);
    if (path) return { kind, path };
  }
  const hint =
    INSTALL_HINT[platform] ??
    "No speech engine is known for this platform; set command in the voice package settings.";
  return {
    problem:
      config.engine === "auto"
        ? `No speech engine found. ${hint}`
        : `The ${config.engine} speech engine was not found. ${hint}`,
  };
}

/** Players for Piper's WAV, in order of preference, with the flags that keep them quiet. */
const PLAYERS: readonly (readonly [string, readonly string[]])[] = [
  ["afplay", []],
  ["paplay", []],
  ["aplay", ["-q"]],
  ["play", ["-q"]],
];

/** The first audio player for a WAV file on `search`, or undefined. */
export function detectPlayer(
  search: string,
): { path: string; args: readonly string[] } | undefined {
  for (const [name, args] of PLAYERS) {
    const path = onPath(name, search);
    if (path) return { path, args };
  }
  return undefined;
}

/** Piper (voice model + a player) or a custom command template; both need the user's own files. */
function detectModelEngine(
  config: Choice,
  kind: "piper" | "custom",
  search: string,
): Engine | { readonly problem: string } {
  if (kind === "custom") {
    if (config.speechCommand === undefined)
      return {
        problem:
          "The custom speech engine needs speechCommand (a command template) in the voice package settings.",
      };
    const [program = "", ...rest] = words(config.speechCommand);
    const path = program.startsWith("/") ? program : onPath(program, search);
    return path !== undefined && runnable(path)
      ? { kind, path, words: rest }
      : { problem: `${program} is not an executable file (speechCommand).` };
  }
  const path = config.command ?? onPath("piper", search);
  if (path === undefined || !runnable(path))
    return {
      problem:
        "Piper was not found. Install piper (pip install piper-tts, or a release from the Piper project) or set command in the voice package settings. SyPi never downloads a speech model.",
    };
  const model = config.speechModel === undefined ? undefined : expandHome(config.speechModel);
  if (model === undefined || !isFile(model))
    return {
      problem:
        model === undefined
          ? "Piper needs a voice model: set speechModel (a .onnx file) in the voice package settings. SyPi never downloads one."
          : `${model} is not a file (speechModel).`,
    };
  for (const [name, args] of PLAYERS) {
    const player = onPath(name, search);
    if (player) return { kind, path, player: { path: player, args } };
  }
  return {
    problem: "Piper writes audio to a file; install a player (afplay, paplay, aplay or sox play).",
  };
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Words per minute as spd-say's relative -100..100 scale, where 0 is its normal speed (about 175). */
const relative = (wpm: number): string =>
  String(Math.max(-100, Math.min(100, Math.round(((wpm - 175) / 175) * 100))));

/** Arguments for one utterance; the text itself goes through stdin, except for spd-say which takes it last. */
export function argvFor(
  kind: EngineKind,
  options: { readonly voice: string | undefined; readonly rate: number; readonly text: string },
): { readonly argv: readonly string[]; readonly stdin: string | undefined } {
  const { voice, rate, text } = options;
  switch (kind) {
    case "say":
      return {
        argv: ["-r", String(rate), ...(voice ? ["-v", voice] : []), "-f", "-"],
        stdin: text,
      };
    case "espeak-ng":
      return {
        argv: ["-s", String(rate), ...(voice ? ["-v", voice] : []), "--stdin"],
        stdin: text,
      };
    case "spd-say":
      return {
        argv: ["-w", "-r", relative(rate), ...(voice ? ["-y", voice] : []), "--", text],
        stdin: undefined,
      };
    default:
      throw new Error(`${kind} runs through stepsFor`);
  }
}

/** One program to run for an utterance. */
export interface Step {
  readonly path: string;
  readonly argv: readonly string[];
  readonly stdin: string | undefined;
}

/**
 * What to run for one utterance: one step, or for Piper two (write a WAV at `wav`, then play it).
 * `model` is the voice model path for Piper and `{model}` of a custom template.
 */
export function stepsFor(
  engine: Engine,
  options: {
    readonly voice: string | undefined;
    readonly rate: number;
    readonly text: string;
    readonly model?: string | undefined;
    readonly wav?: string;
  },
): Step[] {
  const { voice, rate, text, model, wav } = options;
  if (engine.kind === "custom")
    return [
      {
        path: engine.path,
        argv: fill(engine.words ?? [], {
          model: model === undefined ? undefined : expandHome(model),
          voice,
          rate: String(rate),
        }),
        stdin: text,
      },
    ];
  if (engine.kind === "piper") {
    if (!engine.player || model === undefined || wav === undefined)
      throw new Error("Piper needs a player, a voice model and a file to write");
    return [
      {
        path: engine.path,
        argv: [
          "--model",
          expandHome(model),
          "--length_scale",
          String(Math.round((180 / rate) * 100) / 100),
          ...(voice && /^\d+$/u.test(voice) ? ["--speaker", voice] : []),
          "--output_file",
          wav,
        ],
        stdin: text,
      },
      { path: engine.player.path, argv: [...engine.player.args, wav], stdin: undefined },
    ];
  }
  return [{ path: engine.path, ...argvFor(engine.kind, options) }];
}

/** A voice the engine offers: its name and the language it speaks. */
export interface VoiceInfo {
  readonly name: string;
  readonly language: string;
}

/** `say -v ?` lines: the name (it may hold spaces), then the locale, then `# sample`. */
export function parseSayVoices(output: string): VoiceInfo[] {
  return output.split("\n").flatMap((line) => {
    const match = /^(.+?)\s+([A-Za-z]{2,3}[_-][A-Za-z0-9]+)\s+#/u.exec(line);
    return match?.[1] && match[2] ? [{ name: match[1].trim(), language: match[2] }] : [];
  });
}

/** `espeak-ng --voices`: a header row, then `Pty Language Age/Gender VoiceName File Other`. */
export function parseEspeakVoices(output: string): VoiceInfo[] {
  return output
    .split("\n")
    .slice(1)
    .flatMap((line) => {
      const fields = line.trim().split(/\s+/u);
      return fields.length >= 5 && fields[3] && fields[1]
        ? [{ name: fields[3], language: fields[1] }]
        : [];
    });
}

/** The voices an engine can list, or an empty list when it cannot (spd-say, a failure, a slow program). */
export function listVoices(engine: Engine): Promise<VoiceInfo[]> {
  const args =
    engine.kind === "say" ? ["-v", "?"] : engine.kind === "espeak-ng" ? ["--voices"] : undefined;
  if (!args) return Promise.resolve([]);
  const { promise, resolve } = Promise.withResolvers<VoiceInfo[]>();
  execFile(
    engine.path,
    args,
    { timeout: 3000, maxBuffer: 1 << 20, env: { PATH: DEFAULT_PATH } },
    (error, stdout) => {
      if (error) return resolve([]);
      resolve(engine.kind === "say" ? parseSayVoices(stdout) : parseEspeakVoices(stdout));
    },
  );
  return promise;
}
