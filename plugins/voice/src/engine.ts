import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { ENGINE_KINDS, type EngineKind, type Settings } from "./config.ts";

/** Plugin processes get no inherited environment, so PATH is usually absent. */
export const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin";

export interface Engine {
  readonly kind: EngineKind;
  /** Absolute path of the program. */
  readonly path: string;
}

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

const runnable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const onPath = (name: string, search: string): string | undefined =>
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
  config: Pick<Settings, "engine" | "command">,
  platform: string = process.platform,
  searchPath: string | undefined = process.env["PATH"],
): Engine | { readonly problem: string } {
  const search = [searchPath, DEFAULT_PATH].filter(Boolean).join(delimiter);
  const known = CANDIDATES[platform] ?? [];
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
  }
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
