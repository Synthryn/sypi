import { expect, it } from "vitest";
import { Conversation, FRAME, sentences, type Ports } from "../src/conversation.ts";
import { localEngineUrl } from "../src/local-url.ts";
import { settings } from "../src/config.ts";
import { Speaker } from "../src/speaker.ts";
import { speech, transcriber } from "../src/engines.ts";
import { Talk } from "../src/talk.ts";

const loud = () => new Int16Array(FRAME).fill(5000);
const quiet = () => new Int16Array(FRAME);
const feed = (c: Conversation, make: () => Int16Array, count: number) => {
  for (let at = 0; at < count; at++) c.frame(make());
};
const tuning = { level: 600, pauseMs: 300, bargeIn: true };

function fake(text = "hello there") {
  const log: string[] = [];
  const ports: Ports = {
    transcribe: async () => text,
    submit: (said, turn) => log.push(`submit:${said}:${turn}`),
    say: (sentence) => log.push(`say:${sentence}`),
    stopSpeech: () => log.push("stop"),
    changed: () => {},
    failed: (reason) => log.push(`failed:${reason}`),
  };
  return { log, conversation: new Conversation(ports, tuning) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("takes a turn: VAD end → STT → submit → reply spoken sentence by sentence", async () => {
  const { log, conversation } = fake();
  feed(conversation, loud, 20);
  expect(conversation.phase).toBe("listening");
  feed(conversation, quiet, 10); // 300 ms of quiet ends the turn
  expect(conversation.phase).toBe("thinking");
  await settle();
  expect(log).toEqual(["submit:hello there:1"]);
  expect(conversation.reply(1, "First one. Second one!")).toBe(true);
  expect(conversation.phase).toBe("speaking");
  expect(log.slice(1)).toEqual(["say:First one.", "say:Second one!"]);
  conversation.spoken();
  expect(conversation.phase).toBe("listening");
});

it("barge-in: speech over the reply cuts it off and starts a new turn; the old reply is dropped", async () => {
  const { log, conversation } = fake();
  feed(conversation, loud, 20);
  feed(conversation, quiet, 10);
  await settle();
  conversation.reply(1, "A long answer. With more.");
  feed(conversation, () => new Int16Array(FRAME).fill(900), 20); // echo level: not loud enough
  expect(log).not.toContain("stop");
  feed(conversation, loud, 10);
  expect(log).toContain("stop");
  expect(conversation.turn).toBe(2);
  expect(conversation.reply(1, "Stale.")).toBe(false);
  expect(log).not.toContain("say:Stale.");
});

it("mute ignores the microphone and the Stop control silences the reply", async () => {
  const { log, conversation } = fake();
  conversation.mute(true);
  feed(conversation, loud, 40);
  expect(conversation.phase).toBe("listening");
  expect(log).toEqual([]);
  conversation.mute(false);
  feed(conversation, loud, 20);
  feed(conversation, quiet, 10);
  await settle();
  conversation.reply(1, "Talking.");
  conversation.hush();
  expect(log.at(-1)).toBe("stop");
  expect(conversation.phase).toBe("listening");
});

it("cuts long text at spaces", () => {
  const parts = sentences("a ".repeat(10).trim(), 5);
  expect(parts).toHaveLength(4);
  expect(parts.every((part) => part.length <= 5)).toBe(true);
});

it("refuses a non-loopback engine URL and allows the loopback ones", () => {
  for (const url of [
    "http://example.com:8080/v1",
    "https://10.0.0.5/v1",
    "http://localhost.evil.com/v1",
    "http://user:pw@127.0.0.1/v1",
    "ftp://127.0.0.1/",
  ])
    expect(localEngineUrl(url)).toHaveProperty("problem");
  for (const url of ["http://127.0.0.1:8080/v1", "http://localhost:9000", "http://[::1]:8000/v1"])
    expect(localEngineUrl(url)).toHaveProperty("url");
  expect(() => settings({ talkSttUrl: "http://example.com/v1" })).toThrow(/talkSttUrl/);
  expect(settings({ talkSttUrl: "http://127.0.0.1:8080/v1" }).talkSttUrl).toBeDefined();
  expect(transcriber(settings({ talkSttUrl: "http://127.0.0.1:8080/v1" }))).toBeTypeOf("function");
});

it("says what to set up when an engine is missing", () => {
  const speaker = new Speaker();
  const base = { conversation: true, voiceSenders: "voice", command: "/nonexistent/say" };
  const talk = new Talk(speaker, { inbound: () => {}, changed: () => {} });
  expect(talk.start(settings({}))).toMatch(/Conversation is off/);
  expect(talk.start(settings({ conversation: true }))).toMatch(/Voice senders/);
  expect(talk.start(settings({ ...base }))).toMatch(/^⚠ /);
  expect(talk.active).toBe(false);
  expect(speech(settings({ ...base }), speaker)).toHaveProperty("problem");
  speaker.dispose();
});
