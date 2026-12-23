import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { settings } from "../src/config.ts";
import { dictate, dictationView } from "../src/dictate.ts";
import { Dictation } from "../src/dictation.ts";
import { Speaker } from "../src/speaker.ts";
import { ensureHelper } from "../src/system-stt.ts";
import { fakeAudio, withPath } from "./fake-audio.ts";
import { alive } from "./fake.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const made: ReturnType<typeof fakeAudio>[] = [];
const dictations: Dictation[] = [];
const home = process.env["HOME"];
function setup(options?: Parameters<typeof fakeAudio>[0], extra: Record<string, unknown> = {}) {
  const fake = fakeAudio(options);
  made.push(fake);
  process.env["HOME"] = fake.directory;
  const dictation = new Dictation(undefined, 200, undefined);
  dictations.push(dictation);
  const config = settings({
    dictationModel: fake.model,
    dictationStop: "press",
    ...extra,
  });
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
    await eventually(() => expect(fake.lines().some((l) => l.startsWith("PID"))).toBe(true));
    const wav = /(\S+\.wav)/u.exec(fake.lines()[0] ?? "")?.[1] ?? "";
    expect(existsSync(wav)).toBe(true);
    const text = await dictate(dictation, speaker, config, "");
    expect(text).toContain("Heard: hello there");
    expect(text).not.toContain("BLANK_AUDIO");
    expect(fake.lines().find((l) => l.startsWith("TRANSCRIBE"))).toBe(
      `TRANSCRIBE -m ${fake.model} -f ${wav} -l auto -nt -np`,
    );
    expect(existsSync(wav)).toBe(false);
    expect(dictation.status).toMatchObject({
      phase: "done",
      text: "hello there",
      unseen: false,
    });
  });
});

it("a recording that ends by itself is transcribed on its own and /dictate then hands the text over instead of recording again", async () => {
  const { fake, dictation, config, speaker } = setup(
    { recordSeconds: 0.2 },
    { dictationStop: "silence" },
  );
  await withPath(fake.directory, async () => {
    await dictate(dictation, speaker, config, "");
    await eventually(() => expect(dictation.status.phase === "done").toBe(true));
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
    await eventually(() => expect(fake.lines().some((l) => l.startsWith("PID"))).toBe(true));
    const pid = Number(
      fake
        .lines()
        .find((l) => l.startsWith("PID"))
        ?.slice(4),
    );
    expect(await dictate(dictation, speaker, config, "cancel")).toBe("Dictation cancelled.");
    await eventually(() => expect(!alive(pid)).toBe(true));
    expect(dictation.status.phase).toBe("idle");
    expect(await dictate(dictation, speaker, config, "stop")).toBe("Not recording.");
  });
});

it("a failing transcriber reports its own message; a missing model or recorder explains what to install and starts nothing", async () => {
  const failing = setup({ fail: true });
  await withPath(failing.fake.directory, async () => {
    await dictate(failing.dictation, failing.speaker, failing.config, "");
    await eventually(() =>
      expect(failing.fake.lines().some((l) => l.startsWith("PID"))).toBe(true),
    );
    expect(await dictate(failing.dictation, failing.speaker, failing.config, "stop")).toContain(
      "model load failed",
    );
    expect(failing.dictation.status).toMatchObject({
      phase: "failed",
      text: undefined,
    });
  });
  const bare = setup();
  const noModel = settings({ dictationStop: "press" });
  await withPath(bare.fake.directory, async () => {
    expect(await dictate(bare.dictation, bare.speaker, noModel, "")).toContain("never downloads");
  });
  await withPath("/nonexistent", async () => {
    const noRecorder = settings({
      dictationModel: bare.fake.model,
      dictationRecorder: "sox",
    });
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

const helperOk = { path: "/nonexistent/stt" };
function slowHelper() {
  const gate = Promise.withResolvers<typeof helperOk>();
  return { gate, helper: () => gate.promise };
}
function spying(): {
  spawned: string[][];
  spawn: ConstructorParameters<typeof Dictation>[0];
} {
  const spawned: string[][] = [];
  return {
    spawned,
    spawn: (command, args, options) => {
      spawned.push([command, ...args]);
      return spawn(command, args, options);
    },
  };
}

it("cancel while the speech helper is still building spawns no recorder", async () => {
  const { fake, config } = setup(undefined, { dictationEngine: "system" });
  const { gate, helper } = slowHelper();
  const spy = spying();
  const dictation = new Dictation(spy.spawn, 200, undefined, helper);
  dictations.push(dictation);
  await withPath(fake.directory, async () => {
    const starting = dictation.start(config);
    expect(dictation.status.phase).toBe("preparing");
    expect(await dictate(dictation, new Speaker(), config, "cancel")).toBe("Dictation cancelled.");
    gate.resolve(helperOk);
    expect(await starting).toEqual({ problem: "Cancelled." });
    expect(spy.spawned).toEqual([]);
    expect(dictation.status.phase).toBe("idle");
  });
});

it("stop while preparing cancels, and two concurrent starts spawn one recorder", async () => {
  const { fake, config } = setup(undefined, { dictationEngine: "system" });
  const { gate, helper } = slowHelper();
  const spy = spying();
  const dictation = new Dictation(spy.spawn, 200, undefined, helper);
  dictations.push(dictation);
  await withPath(fake.directory, async () => {
    const first = dictation.start(config);
    expect(await dictation.start(config)).toMatchObject({
      problem: expect.stringContaining("Already"),
    });
    gate.resolve(helperOk);
    expect(await first).toBeUndefined();
    expect(spy.spawned).toHaveLength(1);
    dictation.cancel();
  });
  const again = slowHelper();
  const stopped = new Dictation(spy.spawn, 200, undefined, again.helper);
  dictations.push(stopped);
  await withPath(fake.directory, async () => {
    const pending = stopped.start(config);
    expect(await dictate(stopped, new Speaker(), config, "stop")).toBe("Dictation cancelled.");
    again.gate.resolve(helperOk);
    expect(await pending).toEqual({ problem: "Cancelled." });
    expect(spy.spawned).toHaveLength(1);
  });
});

it("a recorder whose session is no longer current still has its folder deleted when it closes", async () => {
  const { fake, config } = setup();
  const spy = spying();
  const owned = new Dictation(spy.spawn, 200, undefined);
  dictations.push(owned);
  await withPath(fake.directory, async () => {
    await owned.start(config);
    const audio = spy.spawned[0]?.find((a) => a.endsWith("speech.wav")) ?? "";
    expect(audio).not.toBe("");
    await eventually(() => expect(existsSync(dirname(audio))).toBe(true));
    (owned as unknown as { session: undefined }).session = undefined;
    await eventually(() => expect(fake.lines().some((l) => l.startsWith("PID"))).toBe(true));
    process.kill(
      Number(
        fake
          .lines()
          .find((l) => l.startsWith("PID"))
          ?.slice(4),
      ),
      "SIGINT",
    );
    await eventually(() => expect(!existsSync(dirname(audio))).toBe(true));
    expect(existsSync(dirname(audio))).toBe(false);
  });
});

it("a failed helper rebuild does not leave the old binary in use", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-helper-"));
  writeFileSync(join(directory, "stt"), "old");
  writeFileSync(join(directory, "stt.swift"), "old source");
  const result = await ensureHelper(directory, "darwin", async (file) => ({
    ok: file.endsWith("xcode-select"),
    output: "boom",
  }));
  expect(result).toMatchObject({ problem: expect.stringContaining("failed") });
  expect(existsSync(join(directory, "stt"))).toBe(false);
  rmSync(directory, { recursive: true, force: true });
});
