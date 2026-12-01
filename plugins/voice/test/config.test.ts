import { expect, it } from "vitest";
import { DEFAULTS, settings } from "../src/config.ts";

it("no settings means the defaults; given ones replace only what they name", () => {
  expect(settings(null)).toEqual(DEFAULTS);
  expect(settings({ rate: 220, voice: "Samantha", autoReplies: true })).toEqual({
    ...DEFAULTS,
    rate: 220,
    voice: "Samantha",
    autoReplies: true,
  });
});

it.each([
  [{ rate: 10 }, "rate"],
  [{ rate: 180.5 }, "rate"],
  [{ engine: "festival" }, "engine"],
  [{ command: "say" }, "command"],
  [{ autoReplies: "yes" }, "autoReplies"],
  [{ approvalPhrase: "  " }, "approvalPhrase"],
  [{ codeBlocks: "hum" }, "codeBlocks"],
  [{ interrupt: "later" }, "interrupt"],
  [{ maxChars: 5 }, "maxChars"],
  [{ panelVoices: -1 }, "panelVoices"],
  [{ speed: 3 }, "speed"],
  [[], "object"],
])("refuses %j instead of guessing", (value, word) => {
  expect(() => settings(value)).toThrow(word);
});

it("the dictation and model settings take their values and are refused when malformed", () => {
  expect(DEFAULTS).toMatchObject({
    dictationEngine: "local",
    dictationStop: "silence",
    dictationLanguage: "auto",
  });
  expect(
    settings({
      dictationEngine: "system",
      dictationModel: "~/models/ggml-base.bin",
      dictationLanguage: "en-US",
      dictationStop: "press",
      dictationSilence: 4,
      dictationCommand: "/usr/bin/tool --in {audio} -m {model}",
      speechModel: "/v/voice.onnx",
      speechCommand: "/usr/bin/tts --voice {voice}",
      engine: "piper",
    }),
  ).toMatchObject({
    dictationEngine: "system",
    dictationSilence: 4,
    engine: "piper",
    dictationLanguage: "en-US",
  });
  // A faster-whisper model may be a plain name.
  expect(settings({ dictationModel: "small" }).dictationModel).toBe("small");
});

it.each([
  [{ dictationEngine: "cloud" }, "dictationEngine"],
  [{ dictationLanguage: "english please" }, "dictationLanguage"],
  [{ dictationSilence: 0 }, "dictationSilence"],
  [{ dictationMaxSeconds: 9999 }, "dictationMaxSeconds"],
  [{ dictationCommand: "/bin/tool {file}" }, "does not know {file}"],
  [{ dictationCommand: "/bin/tool --in x" }, "must contain {audio}"],
  [{ dictationCommand: '/bin/tool "{audio}' }, "unclosed quote"],
  [{ speechCommand: "/bin/tts {text}" }, "does not know {text}"],
  [{ speechModel: "voice.onnx" }, "absolute path"],
  [{ modelFolder: "models" }, "absolute path"],
])("refuses %j", (value, word) => {
  expect(() => settings(value)).toThrow(word);
});
