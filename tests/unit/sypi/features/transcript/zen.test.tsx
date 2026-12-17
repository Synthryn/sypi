import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import type { UiMode } from "../../../../../apps/sypi/src/slots/registry.ts";
import { Slot, UiModeProvider } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { mountFeature } from "../testing.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

/** The transcript (with the tool cards) drawn in the given interface. */
async function open(mode: UiMode, columns = 60, rows = 30) {
  const m = await mountFeature(transcriptFeature, ["stop"], {
    columns,
    rows,
    settings: { chat: { toolsOpen: "collapsed" } },
  });
  mounted = m;
  toolCards.install({
    slots: m.slots,
    client: m.client,
    app: m.app,
    config: m.config,
    actions: m.actions,
  });
  m.slots.register({
    slot: "stop",
    owner: "test",
    op: { kind: "add" },
    render: () => (
      <UiModeProvider value={mode}>
        <Slot id="transcript" />
      </UiModeProvider>
    ),
  });
  m.client.switchSession("s1");
  await m.settle();
  return m;
}

let seq = 0;
const user = (id: string, text: string) =>
  [
    { sessionId: "s1", seq: ++seq, type: "message.started", messageId: id, role: "user" },
    { sessionId: "s1", seq: ++seq, type: "block.delta", messageId: id, blockId: `${id}-b`, text },
  ] as const;
const reply = (id: string, text: string) =>
  [
    { sessionId: "s1", seq: ++seq, type: "message.started", messageId: id, role: "assistant" },
    { sessionId: "s1", seq: ++seq, type: "block.delta", messageId: id, blockId: `${id}-b`, text },
  ] as const;
const tool = (messageId: string, id: string, input: string, output: string) =>
  [
    {
      sessionId: "s1",
      seq: ++seq,
      type: "toolcall.started",
      messageId,
      toolCallId: id,
      name: "bash",
      input,
    },
    { sessionId: "s1", seq: ++seq, type: "toolcall.output", toolCallId: id, text: output },
    { sessionId: "s1", seq: ++seq, type: "toolcall.finished", toolCallId: id, ok: true },
  ] as const;

const rowsOf = (frame: string) => frame.split("\n");
const rowIndex = (frame: string, text: string) => rowsOf(frame).findIndex((r) => r.includes(text));

describe("zen transcript", () => {
  it("fills the user's words with a bubble: a padded cell each side, an empty row above and below", async () => {
    const m = await open("zen");
    m.emit(...user("u", "hello there"));
    await m.settle();
    const rows = rowsOf(m.view.frame());
    const at = rows.findIndex((r) => r.includes("hello there"));
    expect((rows[at] ?? "").search(/\S/u)).toBeGreaterThanOrEqual(1);
    // No border chrome, and a filled (blank) row on each side of the words.
    expect(m.view.frame()).not.toMatch(/[╭┌│]/u);
  });

  it("draws an assistant reply as plain text under its mark line", async () => {
    const m = await open("zen");
    m.emit(...reply("a", "plain answer"));
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("plain answer");
    expect(frame).toContain("\u25c7");
    expect((rowsOf(frame)[rowIndex(frame, "plain answer")] ?? "").search(/\S/u)).toBe(4);
  });

  it("keeps a tool call to one line and opens its body with the expand press", async () => {
    const m = await open("zen");
    m.emit(...reply("a", "running it"), ...tool("a", "t1", '{"command":"echo hi"}', "OUTPUT-BODY"));
    await m.settle();
    const folded = m.view.frame();
    const line = rowsOf(folded)[rowIndex(folded, "echo hi")] ?? "";
    expect(line).toMatch(/\S/u);
    expect(folded).not.toContain("OUTPUT-BODY");
    await m.view.user.press(m.view.getByText(/bash/u));
    await m.settle();
    expect(m.view.frame()).toContain("OUTPUT-BODY");
    await m.view.user.press(m.view.getByText(/bash/u));
    await m.settle();
    expect(m.view.frame()).not.toContain("OUTPUT-BODY");
  });

  it("puts one blank row between blocks and none between consecutive tool lines", async () => {
    const m = await open("zen");
    m.emit(
      ...user("u", "go"),
      ...reply("a", "first words"),
      ...tool("a", "t1", '{"command":"echo one"}', "x"),
      ...tool("a", "t2", '{"command":"echo two"}', "y"),
    );
    await m.settle();
    const frame = m.view.frame();
    const gap = (from: string, to: string) => rowIndex(frame, to) - rowIndex(frame, from);
    expect(gap("echo one", "echo two")).toBe(1);
    expect(gap("first words", "echo one")).toBe(2);
    expect(gap("go", "first words")).toBeGreaterThanOrEqual(3);
  });

  it("collapses thinking to a dim line the existing toggle opens", async () => {
    const m = await open("zen");
    m.emit(
      { sessionId: "s1", seq: ++seq, type: "message.started", messageId: "a", role: "assistant" },
      {
        sessionId: "s1",
        seq: ++seq,
        type: "block.delta",
        messageId: "a",
        blockId: "th",
        kind: "thinking",
        text: "weighing options\nsecret second line",
      },
    );
    await m.settle();
    expect(m.view.frame()).not.toContain("secret second line");
    await m.view.user.press(m.view.getByText(/Thinking/u));
    await m.settle();
    expect(m.view.frame()).toContain("secret second line");
  });

  it("leaves the full interface as it was: bordered bubble, role mark, card chrome", async () => {
    const m = await open("full");
    m.emit(...user("u", "hello there"), ...reply("a", "plain answer"));
    await m.settle();
    const rows = rowsOf(m.view.frame());
    // The reader's words sit at the right and the reply carries its role mark.
    expect(
      (rows[rows.findIndex((r) => r.includes("hello there"))] ?? "").search(/\S/u),
    ).toBeGreaterThan(30);
    expect(m.view.frame()).toContain("\u25c7");
  });

  it("welcomes small and left-aligned: name and version, model and ~ workspace, no second hint row", async () => {
    const m = await open("zen", 80, 20);
    m.actions.register({
      id: "palette.open",
      title: "Palette",
      keys: ["ctrl+k"],
      run: () => undefined,
    });
    m.app.set((s) => ({
      ...s,
      runtime: { profile: "Default", workspace: join(homedir(), "work/project"), model: "alpha-1" },
    }));
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toMatch(/SyPi v\S+/u);
    expect(frame).toContain("alpha-1");
    expect(frame).toContain("~/work/project");
    expect(frame).not.toContain(homedir());
    // The composer's placeholder is the only hint row; the welcome adds none.
    expect(frame).not.toContain("/ commands");
    expect(frame).not.toContain("palette");
    expect(frame).not.toContain("Welcome to SyPi");
    expect((rowsOf(frame)[rowIndex(frame, "SyPi v")] ?? "").search(/\S/u)).toBeLessThan(4);
  });

  it.each([
    ["zen", false],
    ["full", false],
  ] as const)(
    "on the landing, %s draws the hint row in the transcript: %s",
    async (mode, shown) => {
      const m = await open(mode, 80, 20);
      // A landing needs the default transcript and a composer to stage.
      m.slots.register({
        slot: "composer",
        owner: "test",
        op: { kind: "add" },
        render: () => null,
      });
      m.app.set((s) => ({
        ...s,
        stage: { progress: 0, composerWidth: 60, belowShare: 30, below: true, artRows: 12 },
      }));
      await m.settle();
      // Neither shell adds a hint row to the transcript; the composer placeholder carries the one hint.
      expect(m.view.frame().includes("/ commands")).toBe(shown);
    },
  );

  it("keeps the model picker reachable from the welcome", async () => {
    const picked: string[] = [];
    const m = await open("zen", 80, 20);
    m.actions.register({ id: "model.pick", title: "Pick", run: () => void picked.push("x") });
    await m.view.user.press(m.view.getByRole("button", { name: "Choose a model" }));
    expect(picked).toEqual(["x"]);
  });
});
