import { describe, expect, it, vi } from "vitest";
import { installLiveClock, lineOf, mountLive, play } from "./live-client.tsx";

installLiveClock();

const SIZES = [
  [60, 16],
  [60, 20],
  [40, 20],
  [80, 24],
  [120, 36],
] as const;

/** Drafts that make the box grow, change its form, shrink and empty again. */
const DRAFTS = [
  "one line",
  "a line that is too long to stay beside the button of a narrow message box",
  "1\n2\n3\n4\n5\n6",
  "one line",
  "",
];

type Live = Awaited<ReturnType<typeof mountLive>>;

/** Lets a second go by in frames, so what one frame starts the next can go on with. */
const pass = async (t: Live): Promise<void> => {
  for (let at = 0; at < 50; at++) await vi.advanceTimersByTimeAsync(20);
  await t.settle();
};

let seq = 0;
const start = (id: string, role: "user" | "assistant") =>
  ({ type: "message.started", sessionId: "talk", seq: ++seq, messageId: id, role }) as const;
const text = (id: string, words: string) =>
  ({
    type: "block.delta",
    sessionId: "talk",
    seq: ++seq,
    messageId: id,
    blockId: `${id}-text`,
    text: words,
  }) as const;

/** A conversation longer than any of the windows, at its end; `running` leaves its reply going on. */
async function talk(columns: number, rows: number, running: boolean): Promise<Live> {
  const t = await mountLive({ columns, rows });
  t.client.push({ type: "session.opened", sessionId: "talk", seq: ++seq, title: "Talk" });
  for (let at = 0; at < 20; at++) {
    const id = `m${at}`;
    t.client.push(
      start(id, at % 2 === 0 ? "user" : "assistant"),
      text(id, `note ${at}\n\nend ${at}`),
    );
  }
  if (running) t.client.push({ type: "run.started", sessionId: "talk", seq: ++seq, runId: "r" });
  t.client.flush();
  t.client.switchSession("talk");
  await pass(t);
  expect(t.view.frame()).toContain("end 19");
  return t;
}

describe("the transcript while the message box changes its height", () => {
  it.each(SIZES)("stays at its end at %dx%d", async (columns, rows) => {
    const t = await talk(columns, rows, false);
    for (const draft of DRAFTS) {
      t.client.setDraft("talk", draft);
      await pass(t);
      expect(t.view.frame()).toContain("end 19");
      expect(t.view.frame()).not.toContain("Jump to live");
    }
  });

  it.each(SIZES)("stays at its end while a reply streams at %dx%d", async (columns, rows) => {
    const t = await talk(columns, rows, true);
    for (const [at, draft] of DRAFTS.entries()) {
      // The box and the reply grow in one update.
      t.client.setDraft("talk", draft);
      t.client.push(text("m19", `\n\nmore ${at} ${"word ".repeat(30)}\n\nstop ${at}`));
      // A reply holds back its unfinished last line for a moment.
      await play(() => t.view.frame().includes(`stop ${at}`));
      await pass(t);
      expect(t.view.frame()).toContain(`stop ${at}`);
      expect(t.view.frame()).not.toContain("Jump to live");
    }
  });

  it.each(SIZES)("stays where it was scrolled to at %dx%d", async (columns, rows) => {
    const t = await talk(columns, rows, true);
    await t.actions.run("transcript.top");
    await pass(t);
    const place = lineOf(t.view.frame(), "note 0");
    expect(place).toBeGreaterThan(0);
    for (const [at, draft] of DRAFTS.entries()) {
      t.client.setDraft("talk", draft);
      t.client.push(text("m19", `\n\nmore ${at}`));
      await pass(t);
      expect(t.view.frame()).toContain("Jump to live");
      expect(t.view.frame()).not.toContain(`more ${at}`);
    }
    // Compared once the box is low again: a tall one leaves a small window hardly a row of text.
    expect(lineOf(t.view.frame(), "note 0")).toBe(place);
  });

  it.each(SIZES)(
    "is at its end after the first reply of a new session at %dx%d",
    async (columns, rows) => {
      const t = await mountLive({ columns, rows });
      t.client.push({ type: "session.opened", sessionId: "talk", seq: ++seq, title: "Talk" });
      t.client.flush();
      t.client.switchSession("talk");
      await pass(t);
      const reply = `intro ${"word ".repeat(40)}\n\n\`\`\`ts\nexport const a = 1;\n\`\`\`\n\nlast words`;
      t.client.push(start("m0", "user"), text("m0", "A question"), start("m1", "assistant"));
      for (let at = 0; at < reply.length; at += 40) {
        t.client.push(text("m1", reply.slice(at, at + 40)));
        if (at === 80) t.client.setDraft("talk", DRAFTS[1] ?? "");
        if (at === 160) t.client.setDraft("talk", "one line");
        await vi.advanceTimersByTimeAsync(20);
      }
      await pass(t);
      expect(t.view.frame()).toContain("last words");
      expect(t.view.frame()).not.toContain("Jump to live");
    },
  );
});
