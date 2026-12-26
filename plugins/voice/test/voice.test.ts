import { afterEach, expect, it, vi } from "vitest";
import type { PluginHostObserveParams, PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import { settings } from "../src/config.ts";
import { handle } from "../src/hooks.ts";
import { parseSession, type Host, type SessionState } from "../src/host.ts";
import { Dictation } from "../src/dictation.ts";
import { nodesOf, type Panel, type View } from "../src/panel.ts";
import { Recorder } from "../src/recorder.ts";
import { Speaker } from "../src/speaker.ts";
import { Voice } from "../src/voice.ts";
import { alive, fakeEngine } from "./fake.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const scope = {
  sessionId: "session",
  runId: "run",
  runtimeId: "r",
  historyId: "h",
  profileId: "p",
  configRevision: "c1",
  generation: "g",
  operationId: "o",
} as PluginHostScope;
const call = { occurrenceId: "occ", scope };

const made: ReturnType<typeof fakeEngine>[] = [];
const speakers: Speaker[] = [];
afterEach(() => {
  for (const speaker of speakers.splice(0)) speaker.dispose();
  for (const fake of made.splice(0)) fake.remove();
});

/** The plugin with a stand-in host (settings and state in memory), a fake engine and a recording panel. */
function setup(config: Record<string, unknown> = {}, engine = fakeEngine("say", { seconds: 30 })) {
  made.push(engine);
  let state: SessionState = parseSession(null);
  const shown: View[] = [];
  let current = { ...config, command: engine.path };
  const host = {
    instance: { package: { id: "voice" }, generation: "g" },
    settings: async () => settings(current),
    load: async () => ({ state, revision: "r" }),
    update: async (_o: string, _s: unknown, change: (s: SessionState) => void) => {
      change(state);
      state = { ...state };
      return state;
    },
  } as unknown as Host;
  const panel = {
    show: async (_o: string, _s: unknown, view: View) => void shown.push(view),
  } as unknown as Panel;
  const recorder = new Recorder();
  const speaker = new Speaker(undefined, 200);
  speakers.push(speaker);
  const voice = new Voice(host, panel, recorder, speaker, new Dictation(), () => {});
  const say = (handler: string, text = "") => voice.command(handler, { arguments: { text } }, call);
  return {
    engine,
    voice,
    recorder,
    speaker,
    shown,
    say,
    /** A package-settings edit: a new configuration revision. */
    change(next: Record<string, unknown>, revision: string) {
      current = { ...next, command: engine.path };
      return { ...call, scope: { ...scope, configRevision: revision } };
    },
  };
}
const observe = (
  phase: "approval.waiting" | "run.settled",
  outcome: string,
  relatedId: string | null,
) =>
  ({
    occurrenceId: "occ",
    event: {
      phase,
      outcome,
      relatedId,
      eventId: `e-${relatedId}`,
      context: { kind: "operation", scope },
    },
  }) as unknown as PluginHostObserveParams;

it("/speak reads the text you give it through the engine, with Markdown stripped", async () => {
  const t = setup({ rate: 200, voice: "Zoe" });
  const out = (await t.say("speak", "# Hi\n\nSee **this** and [that](http://x.y).")) as {
    text: string;
  };
  expect(out.text).toBe("Speaking 5 words with say.");
  await eventually(() =>
    expect(t.engine.lines().includes("STDIN Hi. See this and that.")).toBe(true),
  );
  expect(t.engine.lines()).toContain("ARGS -r 200 -v Zoe -f -");
});

it("/speak with no text reads the last reply the plugin has seen, and says when there is none", async () => {
  const t = setup();
  expect(((await t.say("speak")) as { text: string }).text).toContain("No reply seen yet");
  t.recorder.messages("session", [
    { role: "user", text: "q" },
    { role: "assistant", text: "Old answer." },
    { role: "assistant", text: "The newest **answer**." },
  ]);
  await t.say("speak");
  await eventually(() => expect(t.engine.lines().includes("STDIN The newest answer.")).toBe(true));
});

it("/speak stop and /hush stop it at once and say when nothing was playing", async () => {
  const t = setup();
  expect(((await t.say("hush")) as { text: string }).text).toBe("Nothing was being spoken.");
  // The runtime shows a command's answer only through the panel.
  expect(t.shown.at(-1)?.notice).toBe("Nothing was being spoken.");
  await t.say("speak", "Something long.");
  await eventually(() => expect(t.engine.pids().length === 1).toBe(true));
  const [pid = 0] = t.engine.pids();
  expect(((await t.say("speak", "stop")) as { text: string }).text).toBe("Stopped speaking.");
  expect(t.speaker.status.speaking).toBe(false);
  await eventually(() => expect(alive(pid)).toBe(false));
  await t.say("speak", "Again.");
  expect(((await t.say("hush")) as { text: string }).text).toBe("Stopped speaking.");
});

it("with no engine it explains instead of speaking, in /speak, the tool and the panel", async () => {
  const t = setup({});
  const bad = new Voice(
    {
      instance: {},
      settings: async () => settings({ command: "/nonexistent/say" }),
      load: async () => ({ state: parseSession(null), revision: null }),
    } as unknown as Host,
    {
      show: async (_o: string, _s: unknown, view: View) => void t.shown.push(view),
    } as unknown as Panel,
    new Recorder(),
    new Speaker(),
    new Dictation(),
    () => {},
  );
  const said = (await bad.command("speak", { arguments: { text: "hi" } }, call)) as {
    text: string;
  };
  expect(said.text).toContain("not an executable file");
  expect(await bad.tool({ text: "hi" }, call)).toMatchObject({
    summary: "Not spoken",
    text: expect.stringContaining("not an executable file"),
  });
  await bad.command("voice", { arguments: { text: "" } }, call);
  expect(t.shown.at(-1)).toMatchObject({ ready: false, voices: [] });
});

it("the model tool speaks, returns a speech card, and reports a problem instead of throwing", async () => {
  const t = setup({ interrupt: "queue" });
  const card = (await t.voice.tool({ text: "Done.\n```js\nx\n```" }, call)) as Record<
    string,
    unknown
  >;
  expect(card).toMatchObject({
    type: "speech",
    summary: "Speaking",
    text: "Done. Code block, 1 lines of js.",
    truncated: false,
    meta: [
      { key: "engine", value: "say" },
      { key: "voice", value: "default" },
      { key: "rate", value: "180 wpm" },
    ],
  });
  expect(await t.voice.tool({ text: "More." }, call)).toMatchObject({ summary: "Queued to speak" });
  await expect(t.voice.tool({ text: "  " }, call)).rejects.toThrow("text must be");
});

it("approval announcements follow the package setting, and the phrase is a setting", async () => {
  const t = setup({});
  // A started engine logs later: only the call to the speaker shows that nothing was said.
  const speak = vi.spyOn(t.speaker, "speak");
  await t.voice.observe(observe("approval.waiting", "pending", "a1"));
  expect(speak).not.toHaveBeenCalled();
  const next = t.change({ autoApprovals: true, approvalPhrase: "Please look." }, "c2");
  const event = observe("approval.waiting", "pending", "a2");
  await t.voice.observe({
    ...event,
    event: { ...event.event, context: { kind: "operation", scope: next.scope } },
  });
  await eventually(() => expect(t.engine.lines().includes("STDIN Please look.")).toBe(true));
});

it("a session switch overrides the package setting, and a failed run speaks its own phrase", async () => {
  const t = setup({ finishedPhrase: "All done.", failedPhrase: "That broke." });
  expect(((await t.say("voice", "finished on")) as { text: string }).text).toBe(
    "Auto-speak for finished is on for this session.",
  );
  await t.voice.observe(observe("run.settled", "completed", null));
  await eventually(() => expect(t.engine.lines().includes("STDIN All done.")).toBe(true));
  await t.voice.observe(observe("run.settled", "failed", null));
  await eventually(() => expect(t.engine.lines().includes("STDIN That broke.")).toBe(true));
  const speak = vi.spyOn(t.speaker, "speak");
  await t.voice.observe(observe("run.settled", "cancelled", null));
  await t.say("voice", "finished off");
  await t.voice.observe(observe("run.settled", "completed", null));
  expect(speak).not.toHaveBeenCalled();
});

const committed = (text: string) =>
  ({
    occurrenceId: "occ",
    event: {
      phase: "message.committed",
      outcome: null,
      relatedId: null,
      eventId: `m-${text}`,
      message: { role: "assistant", text },
      context: { kind: "operation", scope },
    },
  }) as unknown as PluginHostObserveParams;

it("speakMode yield reads the last message when the run completes, instead of the finished phrase", async () => {
  const t = setup(
    { speakMode: "yield", autoFinished: true, interrupt: "queue" },
    fakeEngine("say", { seconds: 0.2 }),
  );
  await t.voice.observe(committed("First thought."));
  await t.voice.observe(committed("The **final** answer."));
  expect(t.engine.pids()).toHaveLength(0);
  await t.voice.observe(observe("run.settled", "completed", null));
  await eventually(() => expect(t.engine.lines().includes("STDIN The final answer.")).toBe(true));
  expect(t.engine.lines().filter((line) => line.startsWith("STDIN"))).toEqual([
    "STDIN The final answer.",
  ]);
  await t.voice.observe(observe("run.settled", "failed", null));
  await eventually(() =>
    expect(t.engine.lines().includes("STDIN SyPi stopped with an error.")).toBe(true),
  );
});

it("speakMode assistant reads each message as it is written", async () => {
  const t = setup(
    { speakMode: "assistant", interrupt: "queue" },
    fakeEngine("say", { seconds: 0.2 }),
  );
  await t.voice.observe(committed("One."));
  await t.voice.observe(committed("Two."));
  await eventually(() =>
    expect(t.engine.lines().includes("STDIN One.") && t.engine.lines().includes("STDIN Two.")).toBe(
      true,
    ),
  );
  expect(t.engine.lines().filter((line) => line.startsWith("STDIN"))).toEqual([
    "STDIN One.",
    "STDIN Two.",
  ]);
});

it("a session switched off reads no message aloud, whatever speakMode says", async () => {
  const t = setup(
    { speakMode: "assistant", interrupt: "queue" },
    fakeEngine("say", { seconds: 0.2 }),
  );
  await t.say("voice", "replies off");
  await t.voice.observe(committed("Muted."));
  expect(t.engine.pids()).toHaveLength(0);
  await t.say("voice", "replies on");
  await t.voice.observe(committed("Heard."));
  await eventually(() => expect(t.engine.lines().includes("STDIN Heard.")).toBe(true));
  expect(t.engine.lines()).not.toContain("STDIN Muted.");

  const yielded = setup(
    { speakMode: "yield", autoFinished: true, interrupt: "queue" },
    fakeEngine("say", { seconds: 0.2 }),
  );
  await yielded.say("voice", "finished off");
  const speak = vi.spyOn(yielded.speaker, "speak");
  await yielded.voice.observe(committed("Muted."));
  await yielded.voice.observe(observe("run.settled", "completed", null));
  expect(speak).not.toHaveBeenCalled();
});

it("an approval is announced once however often the host repeats the event", async () => {
  const t = setup({ autoApprovals: true, interrupt: "queue" });
  await t.voice.observe(observe("approval.waiting", "pending", "a1"));
  await t.voice.observe(observe("approval.waiting", "pending", "a1"));
  await eventually(() => expect(t.engine.pids().length === 1).toBe(true));
  // A second announcement would be queued by the time observe resolved.
  expect(t.engine.pids()).toHaveLength(1);
  expect(t.speaker.status.queued).toBe(0);
});

it("/voice shows the panel: engine line, switches, last spoken and last reply, buttons only when an engine exists", async () => {
  const t = setup({ rate: 140, voice: "Zoe" });
  t.recorder.messages("session", [{ role: "assistant", text: "Earlier reply." }]);
  await t.say("speak", "Hello.");
  await t.say("voice");
  const view = t.shown.at(-1);
  expect(view).toMatchObject({
    speaking: true,
    ready: true,
    spoken: "Hello.",
    lastReply: "Earlier reply.",
  });
  expect(view?.engine).toContain("voice: Zoe · 140 words per minute");
  const nodes = JSON.stringify(nodesOf(view as View));
  for (const text of [
    "Speaking",
    "Last spoken",
    "Last reply seen",
    "Stop speaking",
    "Read last reply",
    "Test the voice",
  ])
    expect(nodes).toContain(text);
  const none = nodesOf({
    ...(view as View),
    ready: false,
    engine: "No speech engine found.",
    speaking: false,
  });
  expect(JSON.stringify(none)).toContain("No speech engine");
  expect(JSON.stringify(none)).not.toContain("Stop speaking");
});

it("the panel voice list is capped by panelVoices", async () => {
  const voices = Array.from({ length: 5 }, (_, at) => ({ name: `V${at}`, language: "en" }));
  const base = {
    notice: "",
    speaking: false,
    queued: 0,
    engine: "e",
    ready: true,
    auto: "a",
    spoken: undefined,
    error: undefined,
    lastReply: undefined,
    voices,
    talkEnabled: false,
    download: undefined,
    talk: { phase: "off" as const, muted: false, line: undefined },
    dictation: {
      phase: "idle" as const,
      ready: false,
      lines: [],
      text: undefined,
      error: undefined,
      models: [],
    },
  };
  const text = (max: number) => JSON.stringify(nodesOf({ ...base, maxVoices: max }));
  expect(text(2)).toContain("V1");
  expect(text(2)).not.toContain("V2");
  expect(text(2)).toContain("Voices (5)");
  expect(text(0)).not.toContain("Voices");
});

const request = (phase: "model.before_request" | "message.before_request", run: "root" | "child") =>
  ({
    phase,
    scope,
    run:
      run === "root"
        ? { kind: "root" }
        : {
            kind: "child",
            rootSessionId: "s",
            owner: { origin: "o", packageId: "p", contributionId: "c" },
          },
    requestId: "q",
    instructions: ["base"],
    messages: [
      { id: "1", role: "assistant", text: "Hi there" },
      { id: "2", role: "user", text: "ok" },
    ],
  }) as unknown as PluginTransformInput;

it("request hooks remember replies, and add the reply instruction only while voice replies are on", async () => {
  const t = setup({ autoReplies: false, replyInstruction: "Say it with voice.speak." });
  const deps = {
    record: (id: string, messages: readonly { role: string; text: string }[]) =>
      t.recorder.messages(id, messages),
    instruction: async (occurrenceId: string, input: PluginTransformInput) => {
      const { config, auto } = await t.voice.control(occurrenceId, input.scope);
      return auto.replies ? config.replyInstruction : undefined;
    },
  };
  expect(await handle(deps, "occ", request("message.before_request", "root"))).toEqual({
    status: "unchanged",
  });
  expect(t.recorder.lastReply("session")).toBe("Hi there");
  expect(await handle(deps, "occ", request("model.before_request", "root"))).toEqual({
    status: "unchanged",
  });
  await t.say("voice", "replies on");
  expect(await handle(deps, "occ", request("model.before_request", "root"))).toEqual({
    status: "replaced",
    value: { instructions: ["base", "Say it with voice.speak."] },
  });
  // A child run is not the user's conversation: it neither records nor gets the instruction.
  expect(await handle(deps, "occ", request("model.before_request", "child"))).toEqual({
    status: "unchanged",
  });
  await t.say("voice", "replies off");
  expect(await handle(deps, "occ", request("model.before_request", "root"))).toEqual({
    status: "unchanged",
  });
});

it("an unexpected failure in a hook leaves the request unchanged", async () => {
  const broken = {
    record: () => {
      throw new Error("x");
    },
    instruction: async () => {
      throw new Error("y");
    },
  };
  expect(await handle(broken, "occ", request("message.before_request", "root"))).toEqual({
    status: "unchanged",
  });
  expect(await handle(broken, "occ", request("model.before_request", "root"))).toEqual({
    status: "unchanged",
  });
});

it("a dictation problem the notice already states shows once", () => {
  const problem = "⚠ No speech-to-text program found. Install whisper.cpp.";
  const nodes = JSON.stringify(
    nodesOf({
      notice: problem,
      speaking: false,
      queued: 0,
      engine: "e",
      ready: true,
      auto: "a",
      spoken: undefined,
      error: undefined,
      lastReply: undefined,
      voices: [],
      maxVoices: 0,
      talkEnabled: false,
      download: undefined,
      talk: { phase: "off", muted: false, line: undefined },
      dictation: {
        phase: "idle",
        ready: false,
        lines: ["Recorder: sox (/usr/bin/sox)", problem],
        text: undefined,
        error: problem.slice(2),
        models: [],
      },
    }),
  );
  expect(nodes.split("No speech-to-text program found")).toHaveLength(2);
  expect(nodes).toContain("Recorder: sox");
});
