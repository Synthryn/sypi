import { describe, expect, it, vi } from "vitest";
import { play, installLiveClock, waiting } from "./live-client.tsx";

installLiveClock();

const COLUMNS = [30, 60, 120];
const ROWS = [6, 10, 16, 24];

type Live = Awaited<ReturnType<typeof waiting>>;

const resize = async (t: Live, columns: number, rows: number): Promise<string> => {
  await t.view.user.resize(columns, rows);
  await vi.advanceTimersByTimeAsync(1000);
  return t.view.frame();
};

/** The client after its run ended, with the message box clicked: it has the keys. */
async function idle(): Promise<Live> {
  const t = await waiting({ columns: 120, rows: 36 });
  await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
  await play(() => !t.view.frame().includes("Permission needed"));
  await vi.advanceTimersByTimeAsync(20_000);
  await t.view.user.press(t.view.getByText(/Message SyPi/u));
  return t;
}

describe("a window resized while a draft is typed", () => {
  it("keeps the draft, Send and the header on screen at every size", async () => {
    const t = await idle();
    await t.view.user.keyboard("my draft");
    const lost: string[] = [];
    for (const columns of COLUMNS)
      for (const rows of ROWS) {
        const frame = await resize(t, columns, rows);
        for (const text of ["my draft", "Send", "◇"])
          if (!frame.includes(text)) lost.push(`${text} at ${columns}x${rows}`);
      }
    expect(lost).toEqual([]);
    await t.view.user.keyboard(" goes on");
    expect(t.view.frame()).toContain("my draft goes on");
  });

  it("shows the caret line of a long draft and Send", async () => {
    const t = await idle();
    const draft = Array.from({ length: 20 }, (_, at) => `line ${at + 1}`).join("\n");
    t.client.setDraft(t.client.get().activeSessionId ?? "", draft);
    for (const [columns, rows] of [
      [40, 16],
      [40, 10],
      [80, 10],
    ] as const) {
      await resize(t, columns, rows);
      await t.view.user.keyboard("{Ctrl+End}");
      const frame = t.view.frame();
      expect(frame).toContain("line 20");
      expect(frame).toContain("Send");
    }
  });
});

describe("an approval in a small window", () => {
  it.each([
    [60, 16],
    [40, 20],
    [40, 16],
  ])("keeps its answers on screen and working at %dx%d", async (columns, rows) => {
    const t = await waiting({ columns: 120, rows: 36 });
    const frame = await resize(t, columns, rows);
    expect(frame).toContain("Allow once");
    expect(frame).toContain("Deny");
    await t.view.user.press(t.view.getByRole("button", { name: /Deny/u }));
    await play(() => !t.view.frame().includes("Permission needed"));
  });
});

describe("a draft typed while an approval waits in a short window", () => {
  it.each([
    [80, 16, 0],
    [80, 17, 0],
    [80, 18, 0],
    [80, 20, 0],
    [80, 24, 0],
    [80, 25, 0],
    [40, 16, 0],
    [80, 16, 2],
    [80, 18, 20],
    [80, 20, 6],
    [80, 24, 8],
  ])(
    "keeps the status bar, the button and the caret at %dx%d with %d lines",
    async (columns, rows, count) => {
      const t = await waiting({ columns: 120, rows: 36 });
      const draft = Array.from({ length: count }, (_, at) => `line ${at + 1}`).join("\n");
      t.client.setDraft(t.client.get().activeSessionId ?? "", draft);
      await resize(t, columns, rows);
      await t.settle();
      await vi.advanceTimersByTimeAsync(500);
      const frame = t.view.frame();
      expect(frame).toContain("Allow once");
      expect(frame).toContain("● runtime");
      expect(frame).toContain(count === 0 ? "Stop" : "Send");
      expect(frame).toContain(count === 0 ? "Message SyPi" : `line ${count}`);
    },
  );
});
