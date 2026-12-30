import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Speaker, type Utterance } from "../src/speaker.ts";
import { alive, fakeEngine } from "./fake.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const made: ReturnType<typeof fakeEngine>[] = [];
const speakers: Speaker[] = [];
function setup(
  options: { seconds?: number; exit?: number; kind?: "say" | "espeak-ng" | "spd-say" } = {},
) {
  const fake = fakeEngine(options.kind ?? "say", options);
  made.push(fake);
  const speaker = new Speaker(undefined, 200);
  speakers.push(speaker);
  const say = (text: string): Utterance => ({
    engine: { kind: options.kind ?? "say", path: fake.path },
    voice: undefined,
    rate: 180,
    text,
  });
  return { fake, speaker, say };
}
afterEach(() => vi.unstubAllEnvs());
afterEach(() => {
  for (const speaker of speakers.splice(0)) speaker.dispose();
  for (const fake of made.splice(0)) fake.remove();
});

it("speaks through the engine with its arguments and the text on stdin, and is quiet when it ends", async () => {
  const { fake, speaker, say } = setup({ seconds: 0.3 });
  expect(speaker.speak(say("hello there"), "replace")).toBe("started");
  expect(speaker.status).toMatchObject({ speaking: true, text: "hello there" });
  await eventually(() => expect(fake.lines().includes("STDIN hello there")).toBe(true));
  expect(fake.lines()).toContain("ARGS -r 180 -f -");
  await eventually(() => expect(!speaker.status.speaking).toBe(true));
  expect(speaker.status).toMatchObject({ speaking: false, error: undefined, text: "hello there" });
});

it("replace cuts the current speech off; queue waits behind it", async () => {
  const { fake, speaker, say } = setup({ seconds: 30 });
  speaker.speak(say("one"), "replace");
  await eventually(() => expect(fake.pids().length === 1).toBe(true));
  expect(speaker.speak(say("two"), "replace")).toBe("started");
  await eventually(() => expect(fake.pids().length === 2).toBe(true));
  const [first = 0, second = 0] = fake.pids();
  await eventually(() => expect(!alive(first)).toBe(true));
  expect(alive(second)).toBe(true);

  expect(speaker.speak(say("three"), "queue")).toBe("queued");
  expect(speaker.status.queued).toBe(1);
  expect(fake.pids()).toHaveLength(2);
  // stop drops the queue as well as the current speech.
  expect(speaker.stop()).toBe(true);
  expect(speaker.status).toMatchObject({ speaking: false, queued: 0 });
  await eventually(() => expect(!alive(second)).toBe(true));
  expect(speaker.stop()).toBe(false);
});

it("queued speech starts when the current one ends", async () => {
  const { fake, speaker, say } = setup({ seconds: 0.2 });
  speaker.speak(say("first"), "queue");
  speaker.speak(say("second"), "queue");
  await eventually(() => expect(fake.lines().includes("STDIN second")).toBe(true));
  await eventually(() => expect(!speaker.status.speaking).toBe(true));
  expect(fake.pids()).toHaveLength(2);
});

it("dispose kills the speech process, so nothing outlives the plugin", async () => {
  const { fake, speaker, say } = setup({ seconds: 60 });
  speaker.speak(say("long"), "replace");
  await eventually(() => expect(fake.pids().length === 1).toBe(true));
  const [pid = 0] = fake.pids();
  expect(alive(pid)).toBe(true);
  speaker.dispose();
  await eventually(() => expect(!alive(pid)).toBe(true));
});

it("a failing engine is reported with its own message and does not block the next utterance", async () => {
  vi.stubEnv("SYPI_PLUGIN_SANDBOX_NOTE", "held by the sandbox");
  const { fake, speaker, say } = setup({ exit: 3 });
  speaker.speak(say("x"), "replace");
  await eventually(() => expect(speaker.status.error !== undefined).toBe(true));
  expect(speaker.status).toMatchObject({ speaking: false, error: "boom held by the sandbox" });
  speaker.speak(say("y"), "replace");
  expect(speaker.status.error).toBeUndefined();
  await eventually(() => expect(fake.lines().includes("STDIN y")).toBe(true));
});

it("a missing program is an error message, not a crash", async () => {
  const { speaker } = setup();
  speaker.speak(
    { engine: { kind: "say", path: "/nonexistent/say" }, voice: undefined, rate: 180, text: "x" },
    "replace",
  );
  await eventually(() => expect(speaker.status.error !== undefined).toBe(true));
  expect(speaker.status.error).toContain("ENOENT");
});

it("spd-say gets its text as the last argument, with no stdin", async () => {
  const { fake, speaker, say } = setup({ kind: "spd-say", seconds: 0.2 });
  speaker.speak(say("spoken words"), "replace");
  await eventually(() => expect(fake.lines().some((line) => line.startsWith("ARGS"))).toBe(true));
  expect(fake.lines()).toContain("ARGS -w -r 3 -- spoken words");
});

it("piper writes a WAV in a private folder, a player plays it, and the folder is gone afterwards", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-piper-run-"));
  made.push({ remove: () => rmSync(dir, { recursive: true, force: true }) } as ReturnType<
    typeof fakeEngine
  >);
  const log = join(dir, "log");
  const script = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const piper = script(
    "piper",
    `for a in "$@"; do prev="$cur"; cur="$a"; [ "$prev" = "--output_file" ] && out="$a"; done; printf 'PIPER %s STDIN %s\\n' "$*" "$(cat)" >> '${log}'; echo wav > "$out"`,
  );
  const player = script("afplay", `echo "PLAY $1 $(cat "$1")" >> '${log}'`);
  const speaker = new Speaker(undefined, 200);
  speakers.push(speaker);
  speaker.speak(
    {
      engine: { kind: "piper", path: piper, player: { path: player, args: [] } },
      voice: undefined,
      rate: 180,
      text: "hello",
      model: "/v/m.onnx",
    },
    "replace",
  );
  await eventually(() => expect(!speaker.status.speaking).toBe(true));
  const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
  expect(lines[0]).toMatch(
    /^PIPER --model \/v\/m\.onnx --length_scale 1 --output_file \S+speech\.wav STDIN hello$/u,
  );
  const wav = /(\S+speech\.wav)/u.exec(lines[0] ?? "")?.[1] ?? "";
  expect(lines[1]).toBe(`PLAY ${wav} wav`);
  expect(existsSync(wav)).toBe(false);
  expect(speaker.status.error).toBeUndefined();
});
