import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  argvFor,
  detect,
  parseEspeakVoices,
  parseSayVoices,
  listVoices,
  stepsFor,
} from "../src/engine.ts";
import { fakeEngine } from "./fake.ts";

const made: ReturnType<typeof fakeEngine>[] = [];
const engine = (name: string) => {
  const fake = fakeEngine(name, { exit: 0 });
  made.push(fake);
  return fake;
};
afterEach(() => {
  for (const fake of made.splice(0)) fake.remove();
});

it("finds the system engine for the platform on the search path, in order of preference", () => {
  const linux = engine("spd-say");
  expect(detect({ engine: "auto", command: undefined }, "linux", linux.directory, "")).toEqual({
    kind: "spd-say",
    path: linux.path,
  });
  const both = engine("espeak-ng");
  const search = `${both.directory}:${linux.directory}`;
  expect(detect({ engine: "auto", command: undefined }, "linux", search, "")).toMatchObject({
    kind: "espeak-ng",
  });
  // Choosing an engine skips the others.
  expect(detect({ engine: "spd-say", command: undefined }, "linux", search, "")).toMatchObject({
    kind: "spd-say",
  });
  const mac = engine("say");
  expect(detect({ engine: "auto", command: undefined }, "darwin", mac.directory, "")).toMatchObject(
    {
      kind: "say",
    },
  );
});

it("with no engine it explains what to install instead of failing, and downloads nothing", () => {
  const empty = engine("unrelated");
  const linux = detect({ engine: "auto", command: undefined }, "linux", empty.directory, "");
  expect(linux).toMatchObject({ problem: expect.stringContaining("espeak-ng") });
  expect(linux).toMatchObject({ problem: expect.stringContaining("never downloads") });
  const named = detect({ engine: "spd-say", command: undefined }, "linux", empty.directory, "");
  expect(named).toMatchObject({
    problem: expect.stringContaining("spd-say speech engine was not found"),
  });
  expect(
    detect({ engine: "auto", command: undefined }, "win32", empty.directory, ""),
  ).toMatchObject({
    problem: expect.stringContaining("No speech engine is known for this platform"),
  });
});

it("an explicit command is used by its name or by the engine setting, and must be executable", () => {
  const custom = engine("my-tts");
  expect(detect({ engine: "espeak-ng", command: custom.path })).toEqual({
    kind: "espeak-ng",
    path: custom.path,
  });
  expect(detect({ engine: "auto", command: custom.path })).toMatchObject({
    problem: expect.stringContaining("set engine"),
  });
  const named = engine("espeak");
  expect(detect({ engine: "auto", command: named.path }, "linux")).toMatchObject({
    kind: "espeak-ng",
  });
  expect(detect({ engine: "auto", command: "/nonexistent/say" })).toMatchObject({
    problem: expect.stringContaining("not an executable"),
  });
});

it("builds each engine's arguments; voice and rate come from the settings", () => {
  const text = "hello";
  expect(argvFor("say", { voice: undefined, rate: 180, text })).toEqual({
    argv: ["-r", "180", "-f", "-"],
    stdin: text,
  });
  expect(argvFor("say", { voice: "Samantha", rate: 220, text }).argv).toEqual([
    "-r",
    "220",
    "-v",
    "Samantha",
    "-f",
    "-",
  ]);
  expect(argvFor("espeak-ng", { voice: "en-us", rate: 150, text })).toEqual({
    argv: ["-s", "150", "-v", "en-us", "--stdin"],
    stdin: text,
  });
  // spd-say takes the text last and a relative rate; a text starting with a dash stays text.
  expect(argvFor("spd-say", { voice: undefined, rate: 175, text: "-x" })).toEqual({
    argv: ["-w", "-r", "0", "--", "-x"],
    stdin: undefined,
  });
  expect(argvFor("spd-say", { voice: "male1", rate: 500, text }).argv).toEqual([
    "-w",
    "-r",
    "100",
    "-y",
    "male1",
    "--",
    text,
  ]);
  expect(argvFor("spd-say", { voice: undefined, rate: 80, text }).argv[2]).toBe("-54");
});

it("reads the voice lists the engines print, names with spaces included", () => {
  expect(
    parseSayVoices(
      [
        "Alex                en_US    # Most people recognize me by my voice.",
        "Bad News            en_US    # The light you see at the end of the tunnel.",
        "Eddy (English (US)) en_US    # Hello! My name is Eddy.",
        "Amélie              fr_CA    # Bonjour, je m’appelle Amélie.",
        "garbage line",
      ].join("\n"),
    ),
  ).toEqual([
    { name: "Alex", language: "en_US" },
    { name: "Bad News", language: "en_US" },
    { name: "Eddy (English (US))", language: "en_US" },
    { name: "Amélie", language: "fr_CA" },
  ]);
  expect(
    parseEspeakVoices(
      [
        "Pty Language       Age/Gender VoiceName          File                 Other Languages",
        " 5  af              --/M      Afrikaans          gmw/af",
        " 5  en-us           --/M      English_(America)  gmw/en-US            (en 3)",
      ].join("\n"),
    ),
  ).toEqual([
    { name: "Afrikaans", language: "af" },
    { name: "English_(America)", language: "en-us" },
  ]);
});

it("lists voices by running the engine, and gives an empty list when it has none to offer", async () => {
  const fake = engine("say");
  expect(await listVoices({ kind: "say", path: fake.path })).toEqual([
    { name: "Zoe", language: "en_US" },
  ]);
  expect(await listVoices({ kind: "spd-say", path: fake.path })).toEqual([]);
  expect(await listVoices({ kind: "say", path: "/nonexistent/say" })).toEqual([]);
});

it("piper needs its program, a voice model file and a player, and says what is missing; custom needs a runnable template", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-piper-"));
  const exe = (name: string) => {
    const path = join(dir, name);
    writeFileSync(path, "#!/bin/sh\n");
    chmodSync(path, 0o755);
    return path;
  };
  const model = join(dir, "v.onnx");
  writeFileSync(model, "m");
  expect(detect({ engine: "piper", command: undefined }, "linux", dir)).toMatchObject({
    problem: expect.stringContaining("Piper was not found"),
  });
  const piper = exe("piper");
  expect(detect({ engine: "piper", command: undefined }, "linux", dir)).toMatchObject({
    problem: expect.stringContaining("needs a voice model"),
  });
  expect(
    detect({ engine: "piper", command: undefined, speechModel: "/no/v.onnx" }, "linux", dir),
  ).toMatchObject({ problem: expect.stringContaining("is not a file") });
  const aplay = exe("afplay");
  const found = detect({ engine: "piper", command: undefined, speechModel: model }, "linux", dir);
  expect(found).toEqual({ kind: "piper", path: piper, player: { path: aplay, args: [] } });
  if ("problem" in found) throw new Error(found.problem);
  expect(stepsFor(found, { voice: "3", rate: 90, text: "hi", model, wav: "/t/s.wav" })).toEqual([
    {
      path: piper,
      argv: [
        "--model",
        model,
        "--length_scale",
        "2",
        "--speaker",
        "3",
        "--output_file",
        "/t/s.wav",
      ],
      stdin: "hi",
    },
    { path: aplay, argv: ["/t/s.wav"], stdin: undefined },
  ]);
  expect(detect({ engine: "custom", command: undefined }, "linux", dir)).toMatchObject({
    problem: expect.stringContaining("speechCommand"),
  });
  exe("tts");
  const custom = detect(
    {
      engine: "custom",
      command: undefined,
      speechCommand: "tts --voice {voice} -m {model} -r {rate}",
    },
    "linux",
    dir,
  );
  expect(custom).toMatchObject({
    kind: "custom",
    words: ["--voice", "{voice}", "-m", "{model}", "-r", "{rate}"],
  });
  expect(
    detect({ engine: "custom", command: undefined, speechCommand: "/nope/tts" }, "linux", dir),
  ).toMatchObject({ problem: expect.stringContaining("not an executable") });
  if ("problem" in custom) throw new Error(custom.problem);
  expect(stepsFor(custom, { voice: undefined, rate: 200, text: "hi", model: "/v/m.onnx" })).toEqual(
    [{ path: custom.path, argv: ["-m", "/v/m.onnx", "-r", "200"], stdin: "hi" }],
  );
});
