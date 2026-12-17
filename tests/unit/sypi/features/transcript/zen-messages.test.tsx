import { afterEach, describe, expect, it } from "vitest";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import type { UiMode } from "../../../../../apps/sypi/src/slots/registry.ts";
import { Slot, UiModeProvider } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { mountFeature } from "../testing.tsx";

type Values = Record<string, Record<string, unknown>>;

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

let seq = 0;
const message = (id: string, role: "user" | "assistant", text: string) =>
  [
    { sessionId: "s1", seq: ++seq, type: "message.started", messageId: id, role },
    { sessionId: "s1", seq: ++seq, type: "block.delta", messageId: id, blockId: `${id}-b`, text },
  ] as const;

/** One user message and one reply, drawn in the given interface; returns the frame's rows. */
async function rows(mode: UiMode, settings: Values = {}, question = "hello there") {
  const m = await mountFeature(transcriptFeature, ["stop"], { columns: 60, rows: 30, settings });
  mounted = m;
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
  m.emit({ sessionId: "s1", seq: ++seq, type: "session.opened", title: "t" });
  m.emit(...message("u", "user", question), ...message("a", "assistant", "plain answer"));
  await m.settle();
  const frame = m.view.frame();
  await m.view.unmount();
  mounted = undefined;
  return frame.split("\n");
}

const at = (frame: readonly string[], text: string) => frame.findIndex((r) => r.includes(text));
const indent = (frame: readonly string[], text: string) =>
  (frame[at(frame, text)] ?? "").search(/\S/u);
// A 12-hour clock writes 9:05 AM with a one-digit hour.
const CLOCK = /\b\d{1,2}:\d\d\b/u;
const widest = (frame: readonly string[]) =>
  Math.max(...frame.filter((r) => r.includes("word")).map((r) => r.trim().length));

describe("zen messages follow the message-look settings", () => {
  it("draws the shared out-of-box look: your block at the right, the reply at the gutter", async () => {
    const base = await rows("zen");
    expect(indent(base, "hello there")).toBeGreaterThan(40);
    expect(indent(base, "plain answer")).toBe(4);
    expect(base.join("\n")).not.toMatch(CLOCK);
    expect(base.join("\n")).not.toContain("SyPi");
    expect(base.join("\n")).not.toContain("\u25c7");
  });

  it("follows chat.userAlign, with auto meaning right here", async () => {
    const left = await rows("zen", { chat: { userAlign: "left" } });
    expect(indent(left, "hello there")).toBeLessThan(8);
    const right = await rows("zen", { chat: { userAlign: "right" } });
    expect(indent(right, "hello there")).toBeGreaterThan(40);
  });

  it("caps a right-hand block at the bubble width", async () => {
    const long = "word ".repeat(30).trim();
    const full = await rows("zen", { transcript: { bubbleWidth: "full" } }, long);
    const half = await rows("zen", { transcript: { bubbleWidth: "1/2" } }, long);
    expect(widest(full)).toBeGreaterThan(widest(half));
    expect(widest(half)).toBeLessThanOrEqual(30);
  });

  it("pads the user block and spaces messages by the shared settings", async () => {
    const gap = (frame: readonly string[]) => at(frame, "plain answer") - at(frame, "hello there");
    const base = gap(await rows("zen"));
    expect(gap(await rows("zen", { transcript: { bubblePaddingY: 0 } }))).toBe(base - 1);
    expect(gap(await rows("zen", { transcript: { bubblePaddingY: 2 } }))).toBe(base + 1);
    expect(gap(await rows("zen", { transcript: { spacing: 3 } }))).toBe(base + 2);
    expect(gap(await rows("zen", { transcript: { spacing: 0 } }))).toBe(base - 1);
  });

  it("draws the author mark and name when the author line follows the full settings", async () => {
    const line = { zenRoleLine: "inherit" };
    const shown = (await rows("zen", { transcript: line })).join("\n");
    expect(shown).toContain("You");
    expect(shown).toContain("\u25c7 SyPi");
    const marksOnly = (await rows("zen", { transcript: { ...line, roleLabels: false } })).join(
      "\n",
    );
    expect(marksOnly).toContain("\u25c7");
    expect(marksOnly).not.toContain("SyPi");
    const none = (
      await rows("zen", {
        transcript: { ...line, roleLabels: false },
        chat: { avatar: "none" },
      })
    ).join("\n");
    expect(none).not.toContain("\u25c7");
    expect(none).not.toContain("You");
  });

  it("adds a time line under each message that obeys the turn and timestamp settings", async () => {
    const on = { zenTimestamps: "inherit" };
    const shown = await rows("zen", { transcript: on });
    expect(shown.filter((r) => CLOCK.test(r)).length).toBe(2);
    expect(shown.findIndex((r) => CLOCK.test(r))).toBeGreaterThan(at(shown, "hello there"));
    const off = await rows("zen", { transcript: on, turns: { timestamps: "off" } });
    expect(off.join("\n")).not.toMatch(CLOCK);
    const hover = await rows("zen", { transcript: on, chat: { timestampWhen: "hover" } });
    expect(hover.join("\n")).not.toMatch(CLOCK);
    const dated = await rows("zen", { transcript: on, chat: { timestampFormat: "date-time" } });
    expect(dated.join("\n")).toMatch(/[A-Z][a-z]{2} \d+ \d{1,2}:\d\d\b/u);
  });

  it("keeps the edges clear by the shared gutter", async () => {
    const some = await rows("zen", { transcript: { gutter: "3" } });
    expect(indent(some, "plain answer")).toBe(5);
    const none = await rows("zen", { transcript: { gutter: "0" } });
    expect(indent(none, "plain answer")).toBe(2);
  });
});
