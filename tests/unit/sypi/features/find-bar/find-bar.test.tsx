import { createFinder } from "../../../../../apps/sypi/src/features/find-bar/finder.ts";
import { afterEach, describe, expect, it } from "vitest";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import { createTranscriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import {
  findBarFeature,
  FIND_OPEN,
} from "../../../../../apps/sypi/src/features/find-bar/index.tsx";

const S = "s1";
const SHIFT_ENTER = "\u001b[13;2u";
/** Alt plus a letter, as a terminal reports it. */
const alt = (letter: string): string => `\u001b${letter}`;
let seq = 0;
const turn = (n: number, text: string, tool = false): UiEvent[] => [
  { sessionId: S, seq: ++seq, type: "message.started", messageId: `u${n}`, role: "user" },
  {
    sessionId: S,
    seq: ++seq,
    type: "block.delta",
    messageId: `u${n}`,
    blockId: `ub${n}`,
    text: `question ${n}`,
  },
  { sessionId: S, seq: ++seq, type: "message.started", messageId: `a${n}`, role: "assistant" },
  { sessionId: S, seq: ++seq, type: "block.delta", messageId: `a${n}`, blockId: `ab${n}`, text },
  ...(tool
    ? ([
        {
          sessionId: S,
          seq: ++seq,
          type: "toolcall.started",
          messageId: `a${n}`,
          toolCallId: `t${n}`,
          name: "bash",
          input: `{"command":"echo"}`,
        },
        {
          sessionId: S,
          seq: ++seq,
          type: "toolcall.output",
          toolCallId: `t${n}`,
          text: `zebra output ${n}`,
        },
        { sessionId: S, seq: ++seq, type: "toolcall.finished", toolCallId: `t${n}`, ok: true },
      ] as const)
    : []),
];

const both: Feature = {
  id: "transcript-and-find",
  install(context) {
    const undo = [
      createTranscriptFeature().install(context),
      toolCards.install(context),
      findBarFeature.install(context),
    ];
    return () => {
      for (const step of undo.toReversed()) step();
    };
  },
};

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  texts: (n: number) => string = (n) => (n % 10 === 3 ? `reply with kiwi ${n}` : `reply ${n}`),
  count = 30,
) {
  seq = 0;
  mounted = await mountFeature(both, ["transcript"], { settings, columns: 100, rows: 24 });
  mounted.client.switchSession(S);
  mounted.emit(
    { sessionId: S, seq: ++seq, type: "session.opened", title: "t" },
    ...Array.from({ length: count }, (_, n) => turn(n, texts(n), n === 13)).flat(),
  );
  await mounted.settle();
  return mounted;
}
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

async function search(text: string) {
  const t = mounted;
  if (t === undefined) throw new Error("not mounted");
  await t.actions.run(FIND_OPEN);
  await t.settle();
  await t.view.user.keyboard(text);
  await t.settle();
  return t;
}

describe("find bar", () => {
  it("opens over the transcript, counts the matches and shows the newest first", async () => {
    await mount();
    expect(mounted?.view.frame()).not.toContain("Find in conversation");
    const t = await search("kiwi");
    const frame = t.view.frame();
    // Three replies mention it (3, 13, 23); the newest is on screen from the live end.
    expect(frame).toContain("3 of 3");
    expect(frame).toContain("reply with kiwi 23");
  });

  it("Enter and Shift+Enter step through the matches and scroll the transcript to each", async () => {
    await mount();
    const t = await search("kiwi");
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    expect(t.view.frame()).toContain("1 of 3");
    expect(t.view.frame()).toContain("reply with kiwi 3");
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    expect(t.view.frame()).toContain("2 of 3");
    expect(t.view.frame()).toContain("reply with kiwi 13");
    await t.view.user.keyboard(SHIFT_ENTER);
    await t.settle();
    expect(t.view.frame()).toContain("1 of 3");
  });

  it("counts a request's text too", async () => {
    await mount();
    const t = await search("question 5");
    expect(t.view.frame()).toContain("1 of 1");
    expect(t.view.frame()).toContain("question 5");
  });

  it("reports no results and an invalid pattern", async () => {
    await mount();
    const t = await search("pineapple");
    expect(t.view.frame()).toContain("No results");
    await t.view.user.keyboard(alt("r"));
    await t.settle();
    await t.view.user.keyboard("(");
    await t.settle();
    expect(t.view.frame()).toContain("Invalid pattern");
  });

  it("finds text inside a tool call and opens its card", async () => {
    await mount();
    const t = await search("zebra");
    expect(t.view.frame()).toContain("1 of 1");
    expect(t.view.frame()).toContain("zebra output 13");
  });

  it("Escape closes the bar and puts the scroll position back", async () => {
    // The glide back runs on the wall clock; jump at once so the test never races a loaded machine.
    await mount({ progress: { smoothJump: false } });
    const t = await search("kiwi");
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    expect(t.view.frame()).not.toContain("reply 29");
    await t.view.user.keyboard("{Escape}");
    await t.settle();
    expect(t.view.frame()).toContain("reply 29");
    expect(t.view.frame()).not.toContain("kiwi");
  });

  it("Escape hands the focus to the composer, so typing goes on there", async () => {
    await mount();
    const t = await search("kiwi");
    let focused = 0;
    t.actions.provide({
      id: "composer.focus",
      title: "Focus the composer",
      run: () => void focused++,
    });
    await t.view.user.keyboard("{Escape}");
    await t.settle();
    expect(focused).toBe(1);
  });

  it("the options change what matches", async () => {
    await mount({}, (n) => (n === 5 ? "Kiwi and kiwifruit" : `reply ${n}`));
    const t = await search("kiwi");
    expect(t.view.frame()).toContain("2 of 2");
    await t.view.user.keyboard(alt("d"));
    await t.settle();
    expect(t.view.frame()).toContain("1 of 1");
    await t.view.user.keyboard(alt("c"));
    await t.settle();
    expect(t.view.frame()).toContain("No results");
  });

  it("settings change the bar: labels, the character threshold and what is searched", async () => {
    const t = await mount();
    t.config.set(
      configWith({ find: { placeholder: "Search here", minChars: 3, includeTools: false } }),
    );
    await t.settle();
    await t.actions.run(FIND_OPEN);
    await t.settle();
    expect(t.view.frame()).toContain("Search here");
    await t.view.user.keyboard("ze");
    await t.settle();
    expect(t.view.frame()).not.toContain("No results");
    await t.view.user.keyboard("bra");
    await t.settle();
    expect(t.view.frame()).toContain("No results");
  });

  it("wraps a matched code line between words, in reading order", async () => {
    const code =
      "try { return await run(); } catch (error) { if (attempt === attempts - 1) throw new Error('retry gave up', { cause: error, attempts, lastDelay }); }";
    await mount({}, (n) => (n === 29 ? `\`\`\`ts\n${code}\n\`\`\`` : `reply ${n}`));
    const t = await search("catch");
    expect(t.view.frame()).toContain("1 of 1");
    const shown = t.view
      .frame()
      .replaceAll(/[^\S ]|[│▌▐█]/gu, " ")
      .replaceAll(/\s+/gu, " ");
    expect(shown).toContain(code);
  });

  it("finds a phrase across formatting and keeps the reply formatted", async () => {
    await mount({}, (n) => (n === 29 ? "## Plan\n\nUse **ripe** `kiwi` fruit" : `reply ${n}`));
    const t = await search("ripe kiwi fruit");
    const frame = t.view.frame();
    expect(frame).toContain("1 of 1");
    expect(frame).not.toContain("**ripe**");
    expect(frame).not.toContain("## Plan");
  });

  it("keeps a table a table while a cell of it is marked", async () => {
    const table = "| Fruit | Stock |\n| --- | --- |\n| kiwi | twelve |";
    await mount({}, (n) => (n === 29 ? table : `reply ${n}`));
    const t = await search("kiwi");
    expect(t.view.frame()).toContain("1 of 1");
    const rows = t.view.frame().split("\n");
    const head = rows.find((row) => row.includes("Fruit"));
    const body = rows.find((row) => row.includes("twelve"));
    expect(body).not.toContain("|");
    expect(body).toContain("kiwi");
    expect(body?.indexOf("twelve")).toBe(head?.indexOf("Stock"));
  });

  it("does not count characters that only format a reply", async () => {
    await mount({}, (n) => (n === 29 ? "Use **ripe** kiwi" : `reply ${n}`));
    const t = await search("**");
    expect(t.view.frame()).toContain("No results");
  });

  it("searches a request as it was typed", async () => {
    await mount();
    mounted?.emit(
      ...turn(30, "reply 30").map((event) =>
        event.type === "block.delta" && event.messageId === "u30"
          ? { ...event, text: "is **mango** ripe" }
          : event,
      ),
    );
    await mounted?.settle();
    const t = await search("**mango**");
    expect(t.view.frame()).toContain("1 of 1");
    expect(t.view.frame()).toContain("**mango**");
  });

  it("says when a pattern takes too long", async () => {
    await mount({}, (n) => (n === 29 ? `${"a".repeat(40)}!` : `reply ${n}`));
    const t = await search("(a+)+$");
    await t.view.user.keyboard(alt("r"));
    await t.settle();
    expect(t.view.frame()).toContain("Pattern too slow");

    // A change to the conversation must not run the slow expression again.
    const finder = createFinder({
      client: t.client,
      actions: t.actions,
      config: () => t.config.get().find,
      collapsedByDefault: () => true,
    });
    finder.open();
    finder.toggle("regex");
    finder.setText("(a+)+$");
    expect(finder.state.get().status).toBe("slow");
    let searched = 0;
    finder.state.subscribe(() => searched++);
    t.emit(...turn(30, "reply 30", false));
    await t.settle();
    expect(searched).toBe(0);
    finder.dispose();
  });

  it("turning the bar off refuses to open it", async () => {
    const t = await mount({ find: { enabled: false } });
    const result = await t.actions.run(FIND_OPEN);
    expect(result.ok).toBe(false);
    await t.settle();
    expect(t.view.frame()).not.toContain("of");
  });
});
