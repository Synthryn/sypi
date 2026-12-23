import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import { afterEach, expect, it } from "vitest";
import { settings } from "../src/config.ts";
import { Dictation } from "../src/dictation.ts";
import { downloadModel } from "../src/download.ts";
import type { Host } from "../src/host.ts";
import type { Panel, View } from "../src/panel.ts";
import { Recorder } from "../src/recorder.ts";
import { Speaker } from "../src/speaker.ts";
import { Voice } from "../src/voice.ts";
import { WHISPER_MODELS, type PinnedModel } from "../src/whisper-models.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const servers: Server[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "voice-dl-"));
  folders.push(made);
  return made;
};

const BYTES = Buffer.from("pretend ggml weights ".repeat(500));
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

async function serve(body: Buffer): Promise<string> {
  const server = createServer((_, response) => response.end(body));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/m.bin`;
}
const pin = (url: string, over: Partial<PinnedModel> = {}): PinnedModel => ({
  id: "tiny.en",
  file: "ggml-tiny.en.bin",
  url,
  sha256: sha(BYTES),
  bytes: BYTES.length,
  ...over,
});

it("moves a model into place only after its size and checksum match, reporting progress", async () => {
  const dir = folder();
  const seen: number[] = [];
  const path = await downloadModel(pin(await serve(BYTES)), dir, ({ done }) => seen.push(done));
  expect(readFileSync(path).equals(BYTES)).toBe(true);
  expect(readdirSync(dir)).toEqual(["ggml-tiny.en.bin"]);
  expect(seen.at(-1)).toBe(BYTES.length);
});

it("discards a download whose bytes do not match the pinned checksum and leaves nothing behind", async () => {
  const dir = folder();
  const tampered = Buffer.from(BYTES);
  tampered[0] = (tampered[0] ?? 0) ^ 1;
  await expect(downloadModel(pin(await serve(tampered)), dir, () => {})).rejects.toThrow(
    /checksum/u,
  );
  expect(readdirSync(dir)).toEqual([]);
});

it("discards a short download and a download that is larger than pinned", async () => {
  const dir = folder();
  const url = await serve(BYTES);
  await expect(downloadModel(pin(url, { bytes: BYTES.length + 1 }), dir, () => {})).rejects.toThrow(
    /ended early/u,
  );
  await expect(downloadModel(pin(url, { bytes: BYTES.length - 1 }), dir, () => {})).rejects.toThrow(
    /larger/u,
  );
  expect(readdirSync(dir)).toEqual([]);
});

it("never overwrites a model that is already in the folder", async () => {
  const dir = folder();
  const url = await serve(BYTES);
  await downloadModel(pin(url), dir, () => {});
  await expect(downloadModel(pin(url), dir, () => {})).rejects.toThrow(/already/u);
});

it("pins every offered model to a commit URL, a 64-hex checksum and a size", () => {
  expect(WHISPER_MODELS.length).toBeGreaterThan(0);
  for (const model of WHISPER_MODELS) {
    expect(model.url).toMatch(
      /^https:\/\/huggingface\.co\/ggerganov\/whisper\.cpp\/resolve\/[0-9a-f]{40}\/ggml-[a-z.]+\.bin$/u,
    );
    expect(model.sha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(model.bytes).toBeGreaterThan(1e7);
  }
});

const scope = { sessionId: "s", configRevision: "c1", generation: "g" } as PluginHostScope;
function voiceFor(config: Record<string, unknown>, models: readonly PinnedModel[]) {
  const shown: View[] = [];
  const host = {
    instance: { package: { id: "voice" }, generation: "g" },
    settings: async () => settings(config),
    load: async () => ({
      state: { replies: null, approvals: null, finished: null },
      revision: "r",
    }),
  } as unknown as Host;
  const panel = {
    show: async (_o: string, _s: unknown, view: View) => void shown.push(view),
  } as unknown as Panel;
  const speaker = new Speaker(undefined, 200);
  const dictation = new Dictation();
  const sent: string[] = [];
  const voice = new Voice(
    host,
    panel,
    new Recorder(),
    speaker,
    dictation,
    (_c, text) => sent.push(text),
    models,
  );
  const press = (nodeId: string) =>
    voice.action({
      occurrenceId: "occ",
      scope,
      nodeId,
      value: { kind: "press" },
    } as never);
  return { voice, shown, press, sent, dictation, speaker };
}

it("fetches a model only when Download model is pressed", async () => {
  const dir = folder();
  const url = await serve(BYTES);
  const { shown, press, speaker } = voiceFor({ modelFolder: dir, downloadModel: "tiny.en" }, [
    pin(url),
  ]);
  try {
    expect(readdirSync(dir)).toEqual([]);
    await press("model-download");
    await eventually(() => expect(existsSync(join(dir, "ggml-tiny.en.bin"))).toBe(true));
    expect(shown.length).toBeGreaterThan(0);
  } finally {
    speaker.dispose();
  }
});

it("refuses to download without an extra model folder instead of picking one", async () => {
  const { press, speaker } = voiceFor({ downloadModel: "tiny.en" }, [pin("http://127.0.0.1:9/x")]);
  try {
    expect(JSON.stringify(await press("model-download"))).toContain("Extra model folder");
  } finally {
    speaker.dispose();
  }
});

it("sends a finished dictation on only with auto-send, Conversation and the voice sender all on", () => {
  const { dictation, sent, speaker } = voiceFor({}, []);
  try {
    const offer = (config: Record<string, unknown>) =>
      dictation.onTranscript?.("hello there", settings(config));
    expect(offer({ dictationAutoSend: true })).toBe(false);
    expect(offer({ dictationAutoSend: true, conversation: true })).toBe(false);
    expect(offer({ conversation: true, voiceSenders: "voice" })).toBe(false);
    expect(sent).toEqual([]);
    expect(offer({ dictationAutoSend: true, conversation: true, voiceSenders: "voice" })).toBe(
      true,
    );
    expect(sent).toEqual(["hello there"]);
  } finally {
    speaker.dispose();
  }
});
