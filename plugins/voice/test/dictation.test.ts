import { existsSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { settings } from "../src/config.ts";
import { dictate, dictationView } from "../src/dictate.ts";
import { Dictation } from "../src/dictation.ts";
import { Speaker } from "../src/speaker.ts";
import { fakeAudio, withPath } from "./fake-audio.ts";
import { alive, until } from "./fake.ts";

const made: ReturnType<typeof fakeAudio>[] = [];
const dictations: Dictation[] = [];
const home = process.env["HOME"];
function setup(options?: Parameters<typeof fakeAudio>[0], extra: Record<string, unknown> = {}) {
  const fake = fakeAudio(options);
  made.push(fake);
  process.env["HOME"] = fake.directory;
  const dictation = new Dictation(undefined, 200, undefined);
  dictations.push(dictation);
  const config = settings({ dictationModel: fake.model, dictationStop: "press", ...extra });
  return { fake, dictation, config, speaker: new Speaker() };
}
afterEach(() => {
  process.env["HOME"] = home;
  for (const d of dictations.splice(0)) d.dispose();
  for (const fake of made.splice(0)) fake.remove();
});

it("records until the second /dictate, transcribes with the chosen model, cleans the text and deletes the audio", async () => {
  const { fake, dictation, config, speaker } = setup();
  await withPath(fake.directory, async () => {
    expect(await dictate(dictation, speaker, config, "")).toContain("Recording");
    expect(dictation.status.phase).toBe("recording");
    await until(() => fake.lines().some((l) => l.startsWith("PID")), "the recorder");
    const wav = /(\S+\.wav)/u.exec(fake.lines()[0] ?? "")?.[1] ?? "";
    expect(existsSync(wav)).toBe(true);
    const text = await dictate(dictation, speaker, config, "");
    expect(text).toContain("Heard: hello there");
    expect(text).not.toContain("BLANK_AUDIO");
    expect(fake.lines().find((l) => l.startsWith("TRANSCRIBE"))).toBe(
      `TRANSCRIBE -m ${fake.model} -f ${wav} -l auto -nt -np`,
    );
    expect(existsSync(wav)).toBe(false);
    expect(dictation.status).toMatchObject({ phase: "done", text: "hello there", unseen: false });
  });
});

it("a recording that ends by itself is transcribed on its own and /dictate then hands the text over instead of recording again", async () => {
  const { fake, dictation, config, speaker } = setup(
    { recordSeconds: 0.2 },
    { dictationStop: "silence" },
  );
  await withPath(fake.directory, async () => {
    await dictate(dictation, speaker, config, "");
    await until(() => dictation.status.phase === "done", "the transcript");
    expect(dictation.status.unseen).toBe(true);
    expect(await dictate(dictation, speaker, config, "")).toContain("Heard: hello there");
    expect(fake.lines().filter((l) => l.startsWith("RECORD"))).toHaveLength(1);
    expect(fake.lines()[0]).toContain("silence 1 0.1 3% 1 2 3%");
  });
});

it("cancel kills the recorder and keeps no audio", async () => {
  const { fake, dictation, config, speaker } = setup();
  await withPath(fake.directory, async () => {
    await dictate(dictation, speaker, config, "");
    await until(() => fake.lines().some((l) => l.startsWith("PID")), "the recorder");
    const pid = Number(
      fake
        .lines()
        .find((l) => l.startsWith("PID"))
        ?.slice(4),
    );
    expect(await dictate(dictation, speaker, config, "cancel")).toBe("Dictation cancelled.");
    await until(() => !alive(pid), "the recorder to die");
    expect(dictation.status.phase).toBe("idle");
    expect(await dictate(dictation, speaker, config, "stop")).toBe("Not recording.");
  });
});

it("a failing transcriber reports its own message; a missing model or recorder explains what to install and starts nothing", async () => {
  const failing = setup({ fail: true });
  await withPath(failing.fake.directory, async () => {
    await dictate(failing.dictation, failing.speaker, failing.config, "");
    await until(() => failing.fake.lines().some((l) => l.startsWith("PID")), "the recorder");
    expect(await dictate(failing.dictation, failing.speaker, failing.config, "stop")).toContain(
      "model load failed",
    );
    expect(failing.dictation.status).toMatchObject({ phase: "failed", text: undefined });
  });
  const bare = setup();
  const noModel = settings({ dictationStop: "press" });
  await withPath(bare.fake.directory, async () => {
    expect(await dictate(bare.dictation, bare.speaker, noModel, "")).toContain("never downloads");
  });
  await withPath("/nonexistent", async () => {
    const noRecorder = settings({ dictationModel: bare.fake.model, dictationRecorder: "sox" });
    expect(await dictate(bare.dictation, bare.speaker, noRecorder, "")).toContain(
      "Install a recorder",
    );
  });
  expect(bare.fake.lines()).toEqual([]);
});

it("the panel view says what is chosen and what is missing, and warns about SSH", async () => {
  const { fake, dictation } = setup();
  await withPath(fake.directory, async () => {
    const ready = dictationView(
      settings({ dictationModel: fake.model, modelFolder: fake.directory }),
      dictation.status,
      true,
      "linux",
    );
    expect(ready).toMatchObject({ ready: true, phase: "idle" });
    expect(ready.lines.join("\n")).toContain(`Model: ${fake.model}`);
    expect(ready.lines.join("\n")).toContain("Over SSH");
    expect(ready.models.map((m) => m.path)).toEqual([fake.model]);
  });
  await withPath("/nonexistent", async () => {
    const view = dictationView(
      settings({ dictationRecorder: "sox" }),
      dictation.status,
      false,
      "linux",
    );
    expect(view.ready).toBe(false);
    expect(view.lines.join("\n")).toContain("Install a recorder");
  });
  const system = dictationView(
    settings({ dictationEngine: "system" }),
    dictation.status,
    false,
    "linux",
  );
  expect(system.lines.join("\n")).toContain("macOS only");
});
