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
const noClock = (frame: readonly string[]) => frame.join("\n").replace(/\d\d:\d\d/gu, "hh:mm");
const widest = (frame: readonly string[]) =>
  Math.max(...frame.filter((r) => r.includes("word")).map((r) => r.trim().length));

describe("minimal messages follow the message-look settings", () => {
  it("keeps the out-of-box look when only the full view's settings are changed", async () => {
    const base = await rows("minimal");
    expect(indent(base, "hello there")).toBeLessThan(3);
    expect(indent(base, "plain answer")).toBe(2);
    expect(base.join("\n")).not.toMatch(CLOCK);
    expect(base.join("\n")).not.toContain("SyPi");
    expect(base.join("\n")).not.toContain("\u25c7");
    // Shared look settings whose Full default would change Minimal stay out of it until it opts in.
    const shared = await rows("minimal", {
      chat: { userAlign: "right", timestampWhen: "always" },
      transcript: { bubbleWidth: "1/2", gutter: 3, roleLabels: true },
    });
    expect(shared).toEqual(base);
  });

  it("puts the user block at the right edge, shrunk to its words", async () => {
    const left = await rows("minimal", { transcript: { minimalUserAlign: "left" } });
    const right = await rows("minimal", { transcript: { minimalUserAlign: "right" } });
    expect(indent(right, "hello there")).toBeGreaterThan(40);
    expect(indent(left, "hello there")).toBeLessThan(3);
    expect(indent(right, "plain answer")).toBe(2);
  });

  it("follows chat.userAlign when asked to inherit", async () => {
    const inherit = { minimalUserAlign: "inherit" };
    const right = await rows("minimal", { transcript: inherit, chat: { userAlign: "right" } });
    const left = await rows("minimal", { transcript: inherit, chat: { userAlign: "left" } });
    expect(indent(right, "hello there")).toBeGreaterThan(40);
    expect(indent(left, "hello there")).toBeLessThan(3);
  });

  it("caps a right-hand block at the bubble width when inheriting it", async () => {
    const long = "word ".repeat(30).trim();
    const right = { minimalUserAlign: "right" };
    const full = await rows("minimal", { transcript: right }, long);
    const half = await rows(
      "minimal",
      { transcript: { ...right, minimalBubbleWidth: "inherit", bubbleWidth: "1/2" } },
      long,
    );
    expect(widest(full)).toBeGreaterThan(40);
    expect(widest(half)).toBeLessThanOrEqual(30);
  });

  it("pads the user block and spaces messages by the shared settings", async () => {
    const gap = (frame: readonly string[]) => at(frame, "plain answer") - at(frame, "hello there");
    const base = gap(await rows("minimal"));
    expect(gap(await rows("minimal", { transcript: { bubblePaddingY: 0 } }))).toBe(base - 1);
    expect(gap(await rows("minimal", { transcript: { bubblePaddingY: 2 } }))).toBe(base + 1);
    expect(gap(await rows("minimal", { transcript: { spacing: 3 } }))).toBe(base + 2);
    expect(gap(await rows("minimal", { transcript: { spacing: 0 } }))).toBe(base - 1);
  });

  it("draws the author mark and name when the author line follows the full settings", async () => {
    const line = { minimalRoleLine: "inherit" };
    const shown = (await rows("minimal", { transcript: line })).join("\n");
    expect(shown).toContain("You");
    expect(shown).toContain("\u25c7 SyPi");
    const marksOnly = (await rows("minimal", { transcript: { ...line, roleLabels: false } })).join(
      "\n",
    );
    expect(marksOnly).toContain("\u25c7");
    expect(marksOnly).not.toContain("SyPi");
    const none = (
      await rows("minimal", {
        transcript: { ...line, roleLabels: false },
        chat: { avatar: "none" },
      })
    ).join("\n");
    expect(none).not.toContain("\u25c7");
    expect(none).not.toContain("You");
  });

  it("adds a time line under each message that obeys the turn and timestamp settings", async () => {
    const on = { minimalTimestamps: "inherit" };
    const shown = await rows("minimal", { transcript: on });
    expect(shown.filter((r) => CLOCK.test(r)).length).toBe(2);
    expect(shown.findIndex((r) => CLOCK.test(r))).toBeGreaterThan(at(shown, "hello there"));
    const off = await rows("minimal", { transcript: on, turns: { timestamps: "off" } });
    expect(off.join("\n")).not.toMatch(CLOCK);
    const hover = await rows("minimal", { transcript: on, chat: { timestampWhen: "hover" } });
    expect(hover.join("\n")).not.toMatch(CLOCK);
    const dated = await rows("minimal", { transcript: on, chat: { timestampFormat: "date-time" } });
    expect(dated.join("\n")).toMatch(/[A-Z][a-z]{2} \d+ \d{1,2}:\d\d\b/u);
  });

  it("keeps the edges clear by the shared gutter when asked to inherit it", async () => {
    const some = await rows("minimal", { transcript: { minimalGutter: "inherit", gutter: 3 } });
    expect(indent(some, "plain answer")).toBe(5);
    const none = await rows("minimal", { transcript: { minimalGutter: "inherit", gutter: 0 } });
    expect(indent(none, "plain answer")).toBe(2);
  });

  it("leaves the full interface unchanged by the minimal-only settings", async () => {
    const base = noClock(await rows("full"));
    const set = noClock(
      await rows("full", {
        transcript: {
          minimalUserAlign: "left",
          minimalBubbleWidth: "inherit",
          minimalRoleLine: "inherit",
          minimalTimestamps: "inherit",
          minimalGutter: "inherit",
        },
      }),
    );
    expect(set).toBe(base);
  });
});
