import { localEngineUrl } from "./local-url.ts";
import { placeholders, words } from "./template.ts";
import { WHISPER_IDS } from "./whisper-models.ts";

/** What the user sets under Settings → Package settings for `voice`; every field is optional. */
export type EngineKind = "say" | "espeak-ng" | "spd-say" | "piper" | "custom";
export const ENGINE_KINDS: readonly EngineKind[] = [
  "say",
  "espeak-ng",
  "spd-say",
  "piper",
  "custom",
];
export type DictationEngine = "local" | "system";
export type RecorderChoice = "auto" | "sox" | "ffmpeg";
export type ToolChoice = "auto" | "whisper-cpp" | "faster-whisper" | "custom";
export type StopOn = "press" | "silence";
export type CodeBlocks = "summarize" | "skip" | "read";
export type Interrupt = "replace" | "queue";
export type SpeakMode = "off" | "yield" | "assistant";

export interface Settings {
  /** Which speech program to use; `auto` takes the first one found for this platform. */
  readonly engine: "auto" | EngineKind;
  /** Absolute path of the speech program, for one outside the usual folders. Needs `engine` unless its name is known. */
  readonly command: string | undefined;
  /** The engine's own voice name (`say -v ?` or `espeak-ng --voices` list them); unset uses its default. */
  readonly voice: string | undefined;
  /** Speaking speed in words per minute. */
  readonly rate: number;
  /** Ask the model to finish each reply by calling voice.speak with a short spoken version. */
  readonly autoReplies: boolean;
  /** The instruction added to model requests while replies are spoken automatically. */
  readonly replyInstruction: string;
  /**
   * Read the assistant's own words aloud: `yield` speaks the last message of a run when it ends,
   * `assistant` speaks every message as it is written. Either replaces `autoReplies` and, for a
   * run that spoke a reply, `finishedPhrase`.
   */
  readonly speakMode: SpeakMode;
  /** Say `approvalPhrase` when a tool call is waiting for the user's approval. */
  readonly autoApprovals: boolean;
  readonly approvalPhrase: string;
  /** Say `finishedPhrase` or `failedPhrase` when a run ends. */
  readonly autoFinished: boolean;
  readonly finishedPhrase: string;
  readonly failedPhrase: string;
  /** Most characters spoken in one go; the rest is cut at a sentence or word. */
  readonly maxChars: number;
  /** What a fenced code block becomes: a spoken summary, nothing, or its source read out. */
  readonly codeBlocks: CodeBlocks;
  /** Spoken for a code block under `summarize`; `{lines}` and `{language}` are filled in. */
  readonly codePhrase: string;
  /** Spoken in place of a bare web address. */
  readonly linkPhrase: string;
  /** Most voices listed in the /voice panel; 0 hides the list. */
  readonly panelVoices: number;
  /** A new utterance either cuts off the current one or waits for it. */
  readonly interrupt: Interrupt;
  /** Piper: the voice model (`.onnx`) to speak with. Never downloaded. */
  readonly speechModel: string | undefined;
  /** Custom engine: a command template (`{model}`, `{voice}`, `{rate}`); the text arrives on stdin. */
  readonly speechCommand: string | undefined;
  /** Dictation: the macOS speech recognizer (a helper built on this Mac) or a local model program. */
  readonly dictationEngine: DictationEngine;
  readonly dictationRecorder: RecorderChoice;
  readonly dictationTool: ToolChoice;
  /** The speech model file (or faster-whisper model name); unset uses the first model found. */
  readonly dictationModel: string | undefined;
  /** Spoken language as a code (`en`, `en-US`) or `auto`. */
  readonly dictationLanguage: string;
  /** Custom transcriber: a command template (`{audio}`, `{model}`, `{language}`) printing the text. */
  readonly dictationCommand: string | undefined;
  readonly dictationStop: StopOn;
  /** Seconds of quiet that end a recording when `dictationStop` is `silence`. */
  readonly dictationSilence: number;
  /** A recording never runs longer than this many seconds. */
  readonly dictationMaxSeconds: number;
  /** The microphone: sox AUDIODEV name, or ffmpeg input (`0`, `default`, `alsa:hw:1`); unset is the default one. */
  readonly dictationDevice: string | undefined;
  /** One more folder searched for speech model files; the panel's Download button saves into it. */
  readonly modelFolder: string | undefined;
  /** The one model the panel's Download button fetches (only when pressed). */
  readonly downloadModel: string;
  /** Send a finished dictation to the session as soon as it is transcribed. Needs the conversation consent below. */
  readonly dictationAutoSend: boolean;
  /** Allow `/voice talk`, the hands-free conversation. Off by default. */
  readonly conversation: boolean;
  /** Host channel ids allowed to start turns; the conversation needs `voice` here. */
  readonly voiceSenders: string;
  readonly voiceApprovers: string;
  /** A local OpenAI-compatible speech-to-text / text-to-speech server; loopback only. */
  readonly talkSttUrl: string | undefined;
  readonly talkTtsUrl: string | undefined;
  readonly talkSttModel: string;
  readonly talkTtsModel: string;
  /** RMS a frame needs to count as speech, and the quiet that ends a turn. */
  readonly talkLevel: number;
  readonly talkPauseMs: number;
  /** Speech over the reply stops it and starts a new turn. */
  readonly talkBargeIn: boolean;
}

export const DEFAULTS: Settings = {
  engine: "auto",
  command: undefined,
  voice: undefined,
  rate: 180,
  autoReplies: false,
  replyInstruction:
    "Voice is on: when you have finished your final answer, call the voice.speak tool once with a short, plain spoken version of it (no code, no markdown, a few sentences).",
  speakMode: "off",
  autoApprovals: false,
  approvalPhrase: "SyPi needs your approval.",
  autoFinished: false,
  finishedPhrase: "SyPi is done.",
  failedPhrase: "SyPi stopped with an error.",
  maxChars: 2000,
  codeBlocks: "summarize",
  codePhrase: "Code block, {lines} lines of {language}.",
  linkPhrase: "link",
  panelVoices: 30,
  interrupt: "replace",
  speechModel: undefined,
  speechCommand: undefined,
  dictationEngine: "local",
  dictationRecorder: "auto",
  dictationTool: "auto",
  dictationModel: undefined,
  dictationLanguage: "auto",
  dictationCommand: undefined,
  dictationStop: "silence",
  dictationSilence: 2,
  dictationMaxSeconds: 120,
  dictationDevice: undefined,
  modelFolder: undefined,
  downloadModel: "base.en",
  dictationAutoSend: false,
  conversation: false,
  voiceSenders: "",
  voiceApprovers: "",
  talkSttUrl: undefined,
  talkTtsUrl: undefined,
  talkSttModel: "whisper-1",
  talkTtsModel: "tts-1",
  talkLevel: 600,
  talkPauseMs: 900,
  talkBargeIn: true,
};

/** A local server address; anything off this machine is refused, never used. */
const localUrl = (value: unknown, name: string): string => {
  if (typeof value !== "string") return bad(`${name} must be a web address`);
  if (value === "") return value; // blank: use the local program instead
  const checked = localEngineUrl(value);
  return "problem" in checked ? bad(`${name}: ${checked.problem}`) : value;
};

const bad = (what: string): never => {
  throw new Error(`Invalid voice settings: ${what}`);
};
const whole = (value: unknown, name: string, min: number, max: number): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : bad(`${name} must be a whole number from ${min} to ${max}`);
const flag = (value: unknown, name: string): boolean =>
  typeof value === "boolean" ? value : bad(`${name} must be true or false`);
const phrase = (value: unknown, name: string, max = 200): string =>
  typeof value === "string" && value.trim() !== "" && value.length <= max && !value.includes("\0")
    ? value
    : bad(`${name} must be a short non-empty text`);
const oneOf = <T extends string>(value: unknown, name: string, allowed: readonly T[]): T =>
  allowed.includes(value as T) ? (value as T) : bad(`${name} is ${allowed.join(", ")}`);
const label = (value: unknown, name: string): string =>
  typeof value === "string" &&
  value.length >= 1 &&
  value.length <= 100 &&
  !value.includes("\0") &&
  !value.includes("\n")
    ? value
    : bad(`${name} is a name`);

const idList = (value: unknown, name: string): string =>
  typeof value === "string" && value.length <= 256 && !value.includes("\0")
    ? value
    : bad(`${name} must be a short text`);
const path = (value: unknown, name: string): string =>
  typeof value === "string" &&
  value.length >= 1 &&
  value.length <= 1024 &&
  !value.includes("\0") &&
  !value.includes("\n") &&
  /^(\/|~\/)/u.test(value)
    ? value
    : bad(`${name} must be an absolute path (or start with ~/)`);
const template = (
  value: unknown,
  name: string,
  allowed: readonly string[],
  need?: string,
): string => {
  const text =
    typeof value === "string" &&
    value.length <= 1024 &&
    !value.includes("\0") &&
    !value.includes("\n")
      ? value
      : bad(`${name} must be a one-line command template`);
  const tokens = words(text);
  const used = placeholders(tokens);
  if (tokens.length === 0) bad(`${name} is empty`);
  const stray = used.find((word) => !allowed.includes(word));
  if (stray !== undefined) bad(`${name} does not know {${stray}} (use ${allowed.join(", ")})`);
  if (need !== undefined && !used.includes(need)) bad(`${name} must contain {${need}}`);
  return text;
};

/** `null`/absent means all defaults; anything unknown or out of range is refused, never guessed. */
export function settings(value: unknown): Settings {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!(key in DEFAULTS)) bad(`unknown setting "${key}"`);
  const pick = <K extends keyof Settings>(key: K, read: (v: unknown) => Settings[K]) =>
    input[key] === undefined ? DEFAULTS[key] : read(input[key]);
  return {
    engine: pick("engine", (v) => oneOf(v, "engine", ["auto", ...ENGINE_KINDS] as const)),
    command: pick("command", (v) =>
      typeof v === "string" && v.startsWith("/") && v.length <= 1024 && !v.includes("\0")
        ? v
        : bad("command must be an absolute path"),
    ),
    voice: pick("voice", (v) => label(v, "voice")),
    rate: pick("rate", (v) => whole(v, "rate", 80, 500)),
    autoReplies: pick("autoReplies", (v) => flag(v, "autoReplies")),
    replyInstruction: pick("replyInstruction", (v) => phrase(v, "replyInstruction", 600)),
    speakMode: pick("speakMode", (v) => oneOf(v, "speakMode", ["off", "yield", "assistant"])),
    autoApprovals: pick("autoApprovals", (v) => flag(v, "autoApprovals")),
    approvalPhrase: pick("approvalPhrase", (v) => phrase(v, "approvalPhrase")),
    autoFinished: pick("autoFinished", (v) => flag(v, "autoFinished")),
    finishedPhrase: pick("finishedPhrase", (v) => phrase(v, "finishedPhrase")),
    failedPhrase: pick("failedPhrase", (v) => phrase(v, "failedPhrase")),
    maxChars: pick("maxChars", (v) => whole(v, "maxChars", 100, 20_000)),
    codeBlocks: pick("codeBlocks", (v) => oneOf(v, "codeBlocks", ["summarize", "skip", "read"])),
    codePhrase: pick("codePhrase", (v) => phrase(v, "codePhrase")),
    linkPhrase: pick("linkPhrase", (v) => phrase(v, "linkPhrase", 40)),
    panelVoices: pick("panelVoices", (v) => whole(v, "panelVoices", 0, 100)),
    interrupt: pick("interrupt", (v) => oneOf(v, "interrupt", ["replace", "queue"])),
    speechModel: pick("speechModel", (v) => path(v, "speechModel")),
    speechCommand: pick("speechCommand", (v) =>
      template(v, "speechCommand", ["model", "voice", "rate"]),
    ),
    dictationEngine: pick("dictationEngine", (v) =>
      oneOf(v, "dictationEngine", ["local", "system"]),
    ),
    dictationRecorder: pick("dictationRecorder", (v) =>
      oneOf(v, "dictationRecorder", ["auto", "sox", "ffmpeg"]),
    ),
    dictationTool: pick("dictationTool", (v) =>
      oneOf(v, "dictationTool", ["auto", "whisper-cpp", "faster-whisper", "custom"]),
    ),
    dictationModel: pick("dictationModel", (v) =>
      typeof v === "string" && /^[/~]/u.test(v)
        ? path(v, "dictationModel")
        : label(v, "dictationModel"),
    ),
    dictationLanguage: pick("dictationLanguage", (v) =>
      typeof v === "string" && /^(auto|[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8})?)$/u.test(v)
        ? v
        : bad("dictationLanguage is auto or a code such as en or en-US"),
    ),
    dictationCommand: pick("dictationCommand", (v) =>
      template(v, "dictationCommand", ["audio", "model", "language"], "audio"),
    ),
    dictationStop: pick("dictationStop", (v) => oneOf(v, "dictationStop", ["press", "silence"])),
    dictationSilence: pick("dictationSilence", (v) => whole(v, "dictationSilence", 1, 10)),
    dictationMaxSeconds: pick("dictationMaxSeconds", (v) =>
      whole(v, "dictationMaxSeconds", 5, 600),
    ),
    dictationDevice: pick("dictationDevice", (v) => label(v, "dictationDevice")),
    modelFolder: pick("modelFolder", (v) => path(v, "modelFolder")),
    downloadModel: pick("downloadModel", (v) => oneOf(v, "downloadModel", WHISPER_IDS)),
    dictationAutoSend: pick("dictationAutoSend", (v) => flag(v, "dictationAutoSend")),
    conversation: pick("conversation", (v) => flag(v, "conversation")),
    voiceSenders: pick("voiceSenders", (v) => idList(v, "voiceSenders")),
    voiceApprovers: pick("voiceApprovers", (v) => idList(v, "voiceApprovers")),
    talkSttUrl: pick("talkSttUrl", (v) => localUrl(v, "talkSttUrl")),
    talkTtsUrl: pick("talkTtsUrl", (v) => localUrl(v, "talkTtsUrl")),
    talkSttModel: pick("talkSttModel", (v) => label(v, "talkSttModel")),
    talkTtsModel: pick("talkTtsModel", (v) => label(v, "talkTtsModel")),
    talkLevel: pick("talkLevel", (v) => whole(v, "talkLevel", 100, 8000)),
    talkPauseMs: pick("talkPauseMs", (v) => whole(v, "talkPauseMs", 300, 5000)),
    talkBargeIn: pick("talkBargeIn", (v) => flag(v, "talkBargeIn")),
  };
}
