import { afterEach, describe, expect, it } from "vitest";
import { chatConfig } from "../../../../../apps/sypi/src/config/domains/chat.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import {
  avatarGlyph,
  codeBlockProps,
  markdownClasses,
  showLinkUrls,
} from "../../../../../apps/sypi/src/features/transcript/chat-look.ts";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { timeText } from "../../../../../apps/sypi/src/features/transcript/turn-header.tsx";
import { mountKit } from "../../ui/testing.tsx";

type Values = Record<string, Record<string, unknown>>;
type Mounted = Awaited<ReturnType<typeof mountFeature>>;

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const chat = (values: Record<string, unknown>) => configWith({ chat: values }).chat;

let seq = 0;
const said = (role: "user" | "assistant", id: string, text: string) =>
  [
    { sessionId: "s1", seq: ++seq, type: "message.started", messageId: id, role },
    { sessionId: "s1", seq: ++seq, type: "block.delta", messageId: id, blockId: `${id}-b`, text },
  ] as const;

async function conversation(texts: { user?: string; reply?: string }, values: Values = {}) {
  const m = await mountFeature(transcriptFeature, ["transcript"], {
    columns: 60,
    rows: 30,
    settings: values,
  });
  mounted = m;
  m.client.switchSession("s1");
  // The session opens empty, so what follows is live and gets a time.
  m.emit({ sessionId: "s1", seq: ++seq, type: "session.opened", title: "t" });
  m.emit(
    ...said("user", "u", texts.user ?? "hello"),
    ...said("assistant", "a", texts.reply ?? "sure"),
  );
  await m.settle();
  return m;
}

const rows = (m: Mounted): string[] => m.view.frame().split("\n");
const rowOf = (m: Mounted, text: string): number =>
  rows(m).findIndex((line) => line.includes(text));
const columnOf = (m: Mounted, text: string): number =>
  (rows(m)[rowOf(m, text)] ?? "").indexOf(text);

const apply = async (m: Mounted, values: Values) => {
  m.config.set(configWith(values));
  await m.settle();
};

describe("chat settings are in the registry", () => {
  it("lists each one under Chat, Tool cards, Composer or Layout with a default that parses", () => {
    const ids = Object.keys(chatConfig((d) => d.default));
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const definition = SETTINGS.get(`chat.${id}`);
      expect(definition?.ui.tab, id).toBe(id.startsWith("tool") ? "Tool cards" : "Chat");
      expect(definition?.parse(definition.default)).toEqual({ value: definition?.default });
    }
    for (const id of ["composer.border", "ui.hints"]) {
      expect(SETTINGS.get(id)?.ui.tab, id).toBe("Composer");
    }
    for (const id of ["labels.composerPlaceholder", "ui.hintText"]) {
      expect(SETTINGS.get(id)?.ui.tab, id).toBe("Interface text");
    }
    for (const id of [
      "header.showSession",
      "header.showModel",
      "header.showTitle",
      "ui.headerSize",
    ]) {
      expect(SETTINGS.get(id)?.ui.tab, id).toBe("Layout");
    }
  });
});

describe("chat.userAlign", () => {
  it("moves your bubble to the left edge while assistant prose stays unboxed on canvas", async () => {
    const m = await conversation({ user: "hello" });
    const right = columnOf(m, "hello");
    expect(right).toBeGreaterThan(40);
    await apply(m, { chat: { userAlign: "left" } });
    expect(columnOf(m, "hello")).toBeLessThan(10);
    // The left-aligned user bubble adds two cells of inner padding.
    expect(columnOf(m, "hello") - columnOf(m, "sure")).toBe(2);
  });
});

describe("chat.avatar", () => {
  it("draws the theme mark, the author's initial or nothing", async () => {
    const values = { transcript: { assistantLabel: "Zed" } };
    const m = await conversation({ reply: "sure" }, values);
    expect(m.view.frame()).toContain("\u25c7");
    await apply(m, { ...values, chat: { avatar: "initial" } });
    expect(m.view.frame()).toContain("Z");
    expect(m.view.frame()).not.toContain("\u25c7");
    await apply(m, { ...values, chat: { avatar: "none" } });
    expect(m.view.frame()).not.toMatch(/[Z\u25c7]/u);
    expect(columnOf(m, "sure")).toBeLessThan(6);
  });

  it("falls back to the role when the name is empty", () => {
    const icons = { user: "u", assistant: "a" } as never;
    expect(avatarGlyph(chat({ avatar: "initial" }), icons, "user", "  ")).toBe("U");
    expect(avatarGlyph(chat({ avatar: "gem" }), icons, "user", "You")).toBe("u");
    expect(avatarGlyph(chat({ avatar: "none" }), icons, "user", "You")).toBe("");
  });
});

describe("chat.timestampWhen and chat.timestampFormat", () => {
  const clock = /\d{1,2}:\d{2}/u;
  const absolute = { turns: { timestamps: "absolute" } };

  it("draws the time only under the pointer when set to hover", async () => {
    const m = await conversation({}, absolute);
    expect(m.view.frame()).toMatch(clock);
    await apply(m, { ...absolute, chat: { timestampWhen: "hover" } });
    expect(m.view.frame()).not.toMatch(clock);
    await m.view.user.hover(m.view.getByText("hello"));
    await m.settle();
    expect(m.view.frame()).toMatch(clock);
  });

  it("writes the date before the clock for date-time", () => {
    const turns = configWith({ turns: { timestamps: "absolute", clock: "24h" } }).turns;
    const at = new Date(2026, 10, 29, 9, 5).getTime();
    expect(timeText(at, at, turns)).toBe("09:05");
    expect(timeText(at, at, turns, true)).toBe("Nov 29 09:05");
  });
});

describe("chat.markdownSpacing and chat.headingStyle", () => {
  const reply = "first\n\nsecond";

  it("leaves more empty rows between paragraphs as spacing grows", async () => {
    const m = await conversation({ reply });
    const gap = () => rowOf(m, "second") - rowOf(m, "first");
    const normal = gap();
    await apply(m, { chat: { markdownSpacing: "tight" } });
    expect(gap()).toBeLessThanOrEqual(normal);
    const tight = gap();
    await apply(m, { chat: { markdownSpacing: "loose" } });
    expect(gap()).toBeGreaterThan(tight);
  });

  it("maps the heading style to classes, with the accent colour only when asked for", () => {
    const sized = markdownClasses(chat({}));
    expect(sized?.["heading1"]).toMatch(/^text-3xl .*text-foreground$/u);
    expect(sized?.["heading2"]).toMatch(/^text-2xl .*text-foreground$/u);
    expect(markdownClasses(chat({ headingStyle: "bold" }))?.["heading1"]).toBe(
      "text-base font-bold text-foreground",
    );
    expect(markdownClasses(chat({ headingStyle: "accent" }))?.["heading6"]).toContain(
      "text-primary",
    );
    expect(markdownClasses(chat({ markdownSpacing: "loose" }))?.["root"]).toContain("gap-y-");
  });
});

describe("the line under a table's head", () => {
  it("is drawn in the colour of the app's other lines", async () => {
    const { view } = await mountKit(
      <div className="flex flex-col">
        <div className={markdownClasses(chat({}))?.["tableHead"] ?? ""}>Head</div>
        <div className="flex flex-col border-b border-hair">Head</div>
      </div>,
    );
    const [head, rule, like, line] = view.ansi().split("\n");
    await view.unmount();
    expect(rule).toContain("─");
    expect([head, rule]).toEqual([like, line]);
  });
});

describe("chat.markdownColors and chat.showLinkUrl", () => {
  it("strips link and inline-code colour when off, and the accent heading with it", () => {
    expect(markdownClasses(chat({ markdownColors: false }))).toMatchObject({
      link: "underline",
      inlineCode: "font-mono rounded-block px-1",
    });
    expect(
      markdownClasses(chat({ markdownColors: false, headingStyle: "accent" }))?.["heading1"],
    ).toContain("text-foreground");
  });

  it("writes a named web link's address after it, but not for code, bare addresses or auto with hyperlinks", () => {
    const text =
      "see [docs](https://a.dev/x) and `[no](https://b.dev)` and [https://c.dev](https://c.dev)";
    expect(showLinkUrls(text, chat({}), true)).toBe(text);
    expect(showLinkUrls(text, chat({ showLinkUrl: "never" }), false)).toBe(text);
    expect(showLinkUrls(text, chat({}), false)).toBe(
      "see [docs](https://a.dev/x) (https://a.dev/x) and `[no](https://b.dev)` and [https://c.dev](https://c.dev)",
    );
    expect(showLinkUrls(text, chat({ showLinkUrl: "always" }), true)).toContain(
      "(https://a.dev/x) (https://a.dev/x)",
    );
  });
});

describe("transcript.thinkingHidden", () => {
  it("leaves thinking blocks out of the reply and keeps its text", async () => {
    const m = await conversation({ reply: "the answer" }, { transcript: { thinkingHidden: true } });
    m.emit({
      sessionId: "s1",
      seq: ++seq,
      type: "block.delta",
      messageId: "a",
      blockId: "a-t",
      kind: "thinking",
      text: "weighing options",
    });
    await m.settle();
    expect(m.view.frame()).toContain("the answer");
    expect(m.view.frame()).not.toContain("Thinking");
    await apply(m, { transcript: { thinkingHidden: false } });
    expect(m.view.frame()).toContain("Thinking");
  });
});

describe("chat.code*", () => {
  const long = Array.from({ length: 40 }, () => "a").join(" + ");
  const reply = `see\n\n\`\`\`ts\n${long} + END\n\`\`\``;

  it("folds long lines by default and clips them when wrapping is off", async () => {
    const m = await conversation({ reply });
    expect(m.view.frame()).toContain("END");
    await apply(m, { chat: { codeWrap: false } });
    expect(m.view.frame()).not.toContain("END");
  });

  it("outlines the block for the line border and fills it by the background setting", async () => {
    const m = await conversation({ reply: "see\n\n```txt\nabc\n```" });
    const plain = rows(m).filter((line) => /[\u2500-\u257f]/u.test(line)).length;
    await apply(m, { chat: { codeBorder: "line" } });
    expect(rows(m).filter((line) => /[\u2500-\u257f]/u.test(line)).length).toBeGreaterThan(plain);
    expect(codeBlockProps(chat({}), false).classes?.root).toContain("bg-card");
    expect(codeBlockProps(chat({ codeBackground: "card" }), false).classes?.root).toContain(
      "bg-card",
    );
    expect(codeBlockProps(chat({ codeBackground: "none" }), false).classes?.root).toContain(
      "bg-transparent",
    );
  });
});

describe("chat.tool*", () => {
  const call = (id: string, name: string, input: string, output: string) =>
    [
      {
        sessionId: "s1",
        seq: ++seq,
        type: "toolcall.started",
        messageId: "a",
        toolCallId: id,
        name,
        input,
      },
      { sessionId: "s1", seq: ++seq, type: "toolcall.output", toolCallId: id, text: output },
      { sessionId: "s1", seq: ++seq, type: "toolcall.finished", toolCallId: id, ok: true },
    ] as const;

  async function withTools(values: Values = {}) {
    const m = await mountFeature(
      {
        id: "both",
        install(c) {
          const stops = [transcriptFeature, toolCards].map((f) => f.install(c));
          return () => stops.forEach((stop) => stop?.());
        },
      },
      ["transcript"],
      { columns: 80, rows: 40, settings: { progress: { cardMotion: false }, ...values } },
    );
    mounted = m;
    m.client.switchSession("s1");
    m.emit(
      ...said("user", "u", "go"),
      { sessionId: "s1", seq: ++seq, type: "message.started", messageId: "a", role: "assistant" },
      ...call("t1", "bash", "echo", "BASHOUT"),
      ...call("t2", "read", "file.ts", "READOUT"),
    );
    await m.settle();
    return m;
  }

  it("opens every card, folds every card, or follows each tool's own setting", async () => {
    const m = await withTools({ tools: { collapsedRead: false } });
    expect(m.view.frame()).toContain("BASHOUT");
    expect(m.view.frame()).toContain("READOUT");
    await apply(m, { chat: { toolsOpen: "collapsed" }, progress: { cardMotion: false } });
    expect(m.view.frame()).not.toContain("BASHOUT");
    expect(m.view.frame()).not.toContain("READOUT");
    await apply(m, {
      chat: { toolsOpen: "per-tool" },
      tools: { collapsedRead: true },
      progress: { cardMotion: false },
    });
    expect(m.view.frame()).toContain("BASHOUT");
    expect(m.view.frame()).not.toContain("READOUT");
  });

  it("toolActivity: concise keeps only header rows, hidden drops the calls", async () => {
    const m = await withTools({ chat: { toolActivity: "concise" } });
    expect(m.view.frame()).toContain("bash");
    expect(m.view.frame()).not.toContain("BASHOUT");
    await apply(m, { chat: { toolActivity: "hidden" }, progress: { cardMotion: false } });
    expect(m.view.frame()).not.toContain("bash");
    expect(m.view.frame()).not.toContain("read");
    await apply(m, { chat: { toolActivity: "detailed" }, progress: { cardMotion: false } });
    expect(m.view.frame()).toContain("BASHOUT");
  });

  it("drops the vertical padding of a card in the compact density", async () => {
    const m = await withTools({ chat: { toolsOpen: "collapsed", toolDensity: "normal" } });
    const gap = () => rowOf(m, "read") - rowOf(m, "bash");
    const normal = gap();
    await apply(m, {
      chat: { toolsOpen: "collapsed", toolDensity: "compact" },
      progress: { cardMotion: false },
    });
    const compact = gap();
    expect(compact).toBeLessThan(normal);
    // Left alone, the cards follow the layout density.
    const follows = async (density: string) => {
      await apply(m, {
        chat: { toolsOpen: "collapsed" },
        layout: { density },
        progress: { cardMotion: false },
      });
      return gap();
    };
    expect(await follows("comfortable")).toBeGreaterThan(await follows("compact"));
    expect(await follows("default")).toBe(compact);
  });
});

describe("a closed thinking block", () => {
  it("cuts its preview at the text column with an ellipsis", async () => {
    const m = await conversation({ reply: "the answer" });
    m.emit({
      sessionId: "s1",
      seq: ++seq,
      type: "block.delta",
      messageId: "a",
      blockId: "a-t",
      kind: "thinking",
      text: `weighing ${"options ".repeat(30)}END`,
    });
    await m.settle();
    const row = rows(m)[rowOf(m, "weighing")] ?? "";
    expect(row).toContain("Thinking");
    expect(row).toContain("\u2026");
    expect(m.view.frame()).not.toContain("END");
  });
});
