import type { Settings } from "./config.ts";
import type { Dictation, DictationStatus, Phase } from "./dictation.ts";
import { discoverModels, type ModelFile } from "./models.ts";
import type { Speaker } from "./speaker.ts";
import { overSsh } from "./ssh.ts";
import { chosenModel, detectRecorder, detectTranscriber } from "./stt.ts";

/** What the panel's dictation section shows. */
export interface DictationView {
  readonly phase: Phase;
  readonly ready: boolean;
  /** One line each for the engine, recorder, model, language and stop rule, or what is missing. */
  readonly lines: readonly string[];
  readonly text: string | undefined;
  readonly error: string | undefined;
  readonly models: readonly ModelFile[];
}

const headWithEllipsis = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max)}…` : value;

export function dictationView(
  config: Settings,
  status: DictationStatus,
  ssh: boolean = overSsh(),
  platform: string = process.platform,
): DictationView {
  const lines: string[] = [];
  let ready = true;
  const need = (problem: string) => {
    ready = false;
    lines.push(`⚠ ${problem}`);
  };
  const recorder = detectRecorder(config);
  if ("problem" in recorder) need(recorder.problem);
  else lines.push(`Recorder: ${recorder.kind} (${recorder.path})`);
  let models: readonly ModelFile[] = [];
  if (config.dictationEngine === "system") {
    if (platform === "darwin")
      lines.push(
        "Engine: macOS on-device speech recognition (a small helper is built on this Mac with Swift the first time; it needs Speech Recognition allowed for your terminal)",
      );
    else need("The system engine is macOS only; set dictationEngine to local.");
  } else {
    const tool = detectTranscriber(config);
    if ("problem" in tool) need(tool.problem);
    else {
      lines.push(`Engine: ${tool.kind} (${tool.path})`);
      const model = chosenModel(config);
      lines.push(
        model === undefined
          ? "Model: none (the program's own default)"
          : `Model: ${model}${config.dictationModel === undefined ? " (first found)" : ""}`,
      );
    }
    if (config.dictationTool !== "custom" && config.dictationCommand === undefined)
      models = discoverModels("whisper", config.modelFolder);
  }
  lines.push(
    `Language: ${config.dictationLanguage} · stops ${
      config.dictationStop === "silence"
        ? `after ${config.dictationSilence} s of quiet (or ${config.dictationMaxSeconds} s)`
        : `when you press Stop (or after ${config.dictationMaxSeconds} s)`
    }`,
  );
  if (ssh)
    lines.push(
      "ⓘ Over SSH: recording uses the microphone of the machine SyPi runs on, not the one you are sitting at.",
    );
  return {
    phase: status.phase,
    ready,
    lines,
    text: status.text,
    error: status.error,
    models,
  };
}

/**
 * `/dictate` toggles: it starts recording, or ends the recording and returns the text. After a
 * recording that stopped by itself it hands over the waiting text instead of starting another.
 */
export async function dictate(
  dictation: Dictation,
  speaker: Speaker,
  config: Settings,
  word: string,
): Promise<string> {
  if (word === "cancel")
    return dictation.cancel() ? "Dictation cancelled." : "Nothing is being dictated.";
  const now = dictation.status;
  const active =
    now.phase === "preparing" || now.phase === "recording" || now.phase === "transcribing";
  if (now.phase === "preparing")
    return dictation.cancel() ? "Dictation cancelled." : "Not recording.";
  if (word === "stop" || active || now.unseen) {
    if (!active && !now.unseen) return "Not recording.";
    const done = await dictation.finish();
    if (done.text === undefined || done.phase === "failed")
      return `⚠ ${done.error ?? "Nothing was heard."}`;
    dictation.claim();
    if (done.sent) return `Heard and sent: ${headWithEllipsis(done.text, 400)}`;
    return `Heard: ${headWithEllipsis(done.text, 400)}\nUse "Put in message" in the /voice panel to edit and send it.`;
  }
  // The speaker would otherwise be heard by the microphone.
  speaker.stop();
  const problem = await dictation.start(config);
  if (problem) return `⚠ ${problem.problem}`;
  return config.dictationStop === "silence"
    ? `Recording… it ends after ${config.dictationSilence} s of quiet. Run /dictate again to see the text.`
    : "Recording… run /dictate again (or press Stop in the /voice panel) to finish.";
}
