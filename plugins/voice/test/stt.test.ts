import { afterEach, expect, it } from "vitest";
import { DEFAULTS, settings } from "../src/config.ts";
import {
  chosenModel,
  cleanTranscript,
  detectRecorder,
  detectTranscriber,
  recordPlan,
  SilenceWatch,
  transcribePlan,
} from "../src/stt.ts";
import { fakeAudio } from "./fake-audio.ts";

const made: ReturnType<typeof fakeAudio>[] = [];
const home = process.env["HOME"];
const audio = (options?: Parameters<typeof fakeAudio>[0]) => {
  const fake = fakeAudio(options);
  made.push(fake);
  // Model discovery reads the home folder: keep the machine's own models out of the tests.
  process.env["HOME"] = fake.directory;
  return fake;
};
afterEach(() => {
  process.env["HOME"] = home;
  for (const fake of made.splice(0)) fake.remove();
});

it("finds a recorder (sox before ffmpeg) and says what to install when there is none", () => {
  const sox = audio();
  expect(detectRecorder(DEFAULTS, sox.directory)).toMatchObject({ kind: "sox" });
  const none = audio({ recorder: "unrelated" });
  expect(detectRecorder({ dictationRecorder: "sox" }, none.directory)).toMatchObject({
    problem: expect.stringContaining("sox was not found. Install a recorder"),
  });
});

it("a whisper.cpp program needs a model: the setting, else the best one found, else an explanation (never a download)", () => {
  const fake = audio();
  const base = { ...DEFAULTS, dictationTool: "auto" as const };
  const missing = detectTranscriber(base, fake.directory);
  expect(missing).toMatchObject({ problem: expect.stringContaining("never downloads") });
  expect(
    detectTranscriber({ ...base, dictationModel: "/no/such/model.bin" }, fake.directory),
  ).toMatchObject({
    problem: expect.stringContaining("is not a file"),
  });
  const given = { ...base, dictationModel: fake.model };
  expect(detectTranscriber(given, fake.directory)).toEqual({
    kind: "whisper-cpp",
    path: fake.transcriber,
  });
  expect(chosenModel(given)).toBe(fake.model);
  // The extra folder is searched too.
  const found = { ...base, modelFolder: fake.directory };
  expect(chosenModel(found)).toBe(fake.model);
  expect(detectTranscriber(found, fake.directory)).toMatchObject({ kind: "whisper-cpp" });
  expect(
    detectTranscriber({ ...base, dictationTool: "faster-whisper" }, fake.directory),
  ).toMatchObject({
    problem: expect.stringContaining("faster-whisper was not found"),
  });
});

it("a command template becomes the transcriber, filled per recording without a shell", () => {
  const fake = audio();
  const config = settings({
    dictationCommand: `${fake.transcriber} --lang {language} -m "{model}" {audio}`,
  });
  const tool = detectTranscriber(config, fake.directory);
  expect(tool).toMatchObject({ kind: "custom", path: fake.transcriber });
  if ("problem" in tool) throw new Error(tool.problem);
  expect(
    transcribePlan(tool, {
      audio: "/t/a b.wav",
      model: "/m/x y.bin",
      language: "en",
      folder: "/t",
    }),
  ).toEqual(["--lang", "en", "-m", "/m/x y.bin", "/t/a b.wav"]);
  expect(
    detectTranscriber(settings({ dictationCommand: "/nope/tool {audio}" }), fake.directory),
  ).toMatchObject({
    problem: expect.stringContaining("not an executable"),
  });
});

it("builds whisper.cpp and faster-whisper arguments with the language reduced to its code", () => {
  const input = { audio: "/t/s.wav", model: "/m/ggml-base.bin", language: "en-US", folder: "/t" };
  expect(transcribePlan({ kind: "whisper-cpp", path: "/x" }, input)).toEqual([
    "-m",
    "/m/ggml-base.bin",
    "-f",
    "/t/s.wav",
    "-l",
    "en",
    "-nt",
    "-np",
  ]);
  expect(
    transcribePlan({ kind: "whisper-cpp", path: "/x" }, { ...input, language: "auto" }).slice(4, 6),
  ).toEqual(["-l", "auto"]);
  expect(
    transcribePlan({ kind: "faster-whisper", path: "/x" }, { ...input, model: undefined }),
  ).toEqual([
    "/t/s.wav",
    "--language",
    "en",
    "--output_format",
    "txt",
    "--output_dir",
    "/t",
    "--verbose",
    "False",
  ]);
});

it("builds sox and ffmpeg recording arguments: stop on press or on silence, device, platform input", () => {
  const sox = { kind: "sox" as const, path: "/usr/bin/rec" };
  const press = {
    dictationStop: "press" as const,
    dictationSilence: 2,
    dictationMaxSeconds: 60,
    dictationDevice: undefined,
  };
  expect(recordPlan(sox, press, "/t/s.wav").argv).toEqual([
    "-q",
    "-r",
    "16000",
    "-c",
    "1",
    "-b",
    "16",
    "/t/s.wav",
    "trim",
    "0",
    "60",
  ]);
  const quiet = { ...press, dictationStop: "silence" as const, dictationDevice: "Built-in" };
  const soxQuiet = recordPlan({ kind: "sox", path: "/usr/bin/sox" }, quiet, "/t/s.wav");
  expect(soxQuiet.argv.slice(0, 2)).toEqual(["-d", "-q"]);
  expect(soxQuiet.argv.slice(-7)).toEqual(["silence", "1", "0.1", "3%", "1", "2", "3%"]);
  expect(soxQuiet.env).toEqual({ AUDIODEV: "Built-in" });
  const ffmpeg = { kind: "ffmpeg" as const, path: "/usr/bin/ffmpeg" };
  const mac = recordPlan(ffmpeg, quiet, "/t/s.wav", "darwin");
  expect(mac.argv.slice(2, 6)).toEqual(["-f", "avfoundation", "-i", ":Built-in"]);
  expect(mac.watchSilence).toBe(true);
  expect(mac.argv).toContain("silencedetect=noise=-35dB:d=2");
  expect(recordPlan(ffmpeg, press, "/t/s.wav", "linux").argv.slice(2, 6)).toEqual([
    "-f",
    "pulse",
    "-i",
    "default",
  ]);
  expect(
    recordPlan(ffmpeg, { ...press, dictationDevice: "alsa:hw:1" }, "/t/s.wav", "linux").argv.slice(
      2,
      6,
    ),
  ).toEqual(["-f", "alsa", "-i", "hw:1"]);
  expect(recordPlan(ffmpeg, press, "/t/s.wav", "linux").watchSilence).toBe(false);
});

it("ffmpeg's quiet report ends a recording only after speech was heard", () => {
  const watch = new SilenceWatch();
  expect(watch.feed("[silencedetect] silence_start: 0")).toBe(false);
  expect(watch.feed("[silencedetect] silence_end: 1.5 | silence_duration: 1.5")).toBe(false);
  expect(watch.feed("[silencedetect] silence_start: 3.2")).toBe(true);
});

it("drops whisper's non-speech markers and extra whitespace", () => {
  expect(cleanTranscript(" hello\n there [BLANK_AUDIO] [Music] ")).toBe("hello there");
  expect(cleanTranscript("[BLANK_AUDIO]")).toBe("");
});
