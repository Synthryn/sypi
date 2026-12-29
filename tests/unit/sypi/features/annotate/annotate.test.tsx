import { afterEach, describe, expect, it } from "vitest";
import { edit, TWO_HUNKS } from "../changes-review/harness.tsx";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { CHANGES_REVIEW_OPEN } from "../../../../../apps/sypi/src/features/changes-review/ids.ts";
import { changesReviewFeature } from "../../../../../apps/sypi/src/features/changes-review/index.tsx";
import { createContextMenuFeature } from "../../../../../apps/sypi/src/features/context-menu/index.tsx";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import {
  annotateFeature,
  createAnnotations,
  withAnnotations,
} from "../../../../../apps/sypi/src/features/annotate/index.tsx";
import { parseRange } from "../../../../../apps/sypi/src/features/annotate/notes.ts";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { mountMenu, unmountMenu } from "../context-menu/harness.tsx";

afterEach(unmountMenu);

type Mounted = Awaited<ReturnType<typeof mountMenu>>;
const flat = (m: Mounted): string => m.view.frame().replaceAll(/\s+/gu, " ");

async function annotateMessage(m: Mounted, text: string, lines: string, note: string) {
  await m.view.user.hover(m.view.getByText(text, { exact: false }));
  await m.actions.run("contextmenu.open");
  await m.settle();
  await m.view.user.press(m.view.getByRole("menuitem", { name: "Annotate" }));
  m.client.flush();
  await m.settle();
  if (lines !== "") {
    await m.view.user.type(m.view.getByRole("textbox", { name: "Lines (2 or 2-4)" }), lines);
  }
  await m.view.user.type(m.view.getByRole("textbox", { name: "Your note" }), note);
  await m.view.user.keyboard("{Enter}");
  await m.settle();
}

describe("annotating a message", () => {
  it("pins a note to chosen lines from the menu and lists it in the tray, removable", async () => {
    const m = await mountMenu();
    m.say("assistant-1", "assistant", "alpha\n\nbeta\n\ngamma");
    await m.settle();
    await annotateMessage(m, "alpha", "1", "why alpha?");
    const frame = flat(m);
    expect(frame).toContain("Notes (1)");
    expect(frame).toContain("message assistant-1");
    expect(frame).toContain("why alpha?");
    await m.view.user.press(m.view.getByRole("button", { name: "x" }));
    await m.settle();
    expect(flat(m)).not.toContain("Notes (1)");
  });

  it("refuses lines outside the text and an empty note, naming the fault", async () => {
    const m = await mountMenu();
    m.say("assistant-1", "assistant", "only line");
    await m.settle();
    await annotateMessage(m, "only", "7", "x");
    expect(flat(m)).toContain("Lines must be a number or a range inside 1-1.");
    expect(flat(m)).not.toContain("Notes (1)");
  });

  it("refuses an empty note, then takes one once written", async () => {
    const m = await mountMenu();
    m.say("assistant-1", "assistant", "only line");
    await m.settle();
    await annotateMessage(m, "only", "1", " ");
    expect(flat(m)).toContain("Write a note first.");
    expect(flat(m)).not.toContain("Notes (1)");
    await m.view.user.type(m.view.getByRole("textbox", { name: "Your note" }), "now real");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(flat(m)).toContain("Notes (1)");
  });

  it("shows every line of a long text and takes a note on any of them", async () => {
    const m = await mountMenu();
    m.say(
      "assistant-1",
      "assistant",
      Array.from({ length: 30 }, (_, i) => `row${i + 1}x`).join("\n"),
    );
    await m.settle();
    await annotateMessage(m, "row1x", "20", "late line");
    expect(m.view.queryByText("Lines must be", { exact: false })).toBeNull();
    expect(flat(m)).toContain("assistant-1:20");
    expect(flat(m)).toContain("Notes (1)");
  });

  it("offers nothing when annotate.enabled is off", async () => {
    const m = await mountMenu({ settings: { annotate: { enabled: false } } });
    m.say("assistant-1", "assistant", "hello there");
    await m.settle();
    await m.view.user.hover(m.view.getByText("hello", { exact: false }));
    await m.actions.run("contextmenu.open");
    await m.settle();
    expect(m.view.getByRole("menu")).toBeDefined();
    expect(m.view.queryByRole("menuitem", { name: "Annotate" })).toBeNull();
    expect(selectDraft(m.client.get(), "s1")).toBe("");
  });
});

const recorder = () => {
  const sent: string[] = [];
  const control = {
    send: (text: string) => {
      sent.push(text);
      return Promise.resolve({ ok: sent.length !== 2 });
    },
  } as unknown as RuntimeControl;
  return { control, sent };
};

describe("sending notes", () => {
  const ui = configWith({}).annotate;
  it("adds source, excerpt and note after the prompt, cuts long excerpts, and clears only after a sent prompt", async () => {
    const annotations = createAnnotations();
    annotations.add("s1", {
      source: "src/a.ts:3-8",
      excerpt: ["l3", "l4", "l5", "l6", "l7", "l8"],
      note: "simplify",
    });
    const { control, sent } = recorder();
    const wired = withAnnotations(control, {
      client: { get: () => ({ activeSessionId: "s1" }) } as never,
      config: { get: () => configWith({}) },
      annotations,
    });
    await wired.send("fix it");
    expect(sent[0]).toBe(
      "fix it\n\nNotes on earlier text (1):\n\n1. src/a.ts:3-8\n> l3\n> l4\n> l5\n> … 3 more lines\nNote: simplify",
    );
    expect(annotations.block("s1", ui)).toBe("");
    annotations.add("s1", { source: "x", excerpt: ["q"], note: "n" });
    await wired.send("");
    expect(sent[1]).toContain("Notes on earlier text (1):");
    expect(annotations.block("s1", ui)).not.toBe("");
  });

  it("reads ranges as 1-based inclusive lines", () => {
    expect(parseRange("", 3)).toEqual([0, 2]);
    expect(parseRange("2-3", 3)).toEqual([1, 2]);
    expect(parseRange("4", 3)).toBeUndefined();
    expect(parseRange("3-2", 3)).toBeUndefined();
  });
});

const wire = (config: ReturnType<typeof configWith>, annotations = createAnnotations()) => {
  const sent: string[] = [];
  let release: (() => void) | undefined;
  const control = {
    send: (text: string) => {
      sent.push(text);
      return new Promise((resolve) => {
        release = () => resolve({ ok: true });
      });
    },
  } as unknown as RuntimeControl;
  const wired = withAnnotations(control, {
    client: { get: () => ({ activeSessionId: "s1" }) } as never,
    config: { get: () => config },
    annotations,
  });
  return { annotations, wired, sent, release: () => release?.() };
};

describe("notes and the setting", () => {
  const note = { source: "x", excerpt: ["q"], note: "n" };

  it("keeps notes through an in-flight send that did not include them", async () => {
    const { annotations, wired, sent, release } = wire(configWith({}));
    annotations.add("s1", note);
    const pending = wired.send("go");
    annotations.add("s1", { ...note, note: "later" });
    release();
    await pending;
    expect(sent[0]).not.toContain("later");
    expect(annotations.notes.get()["s1"]?.map((n) => n.note)).toEqual(["later"]);
  });

  it("discards pinned notes when turned off, so turning it on does not send them", async () => {
    const m = await mountMenu();
    m.say("assistant-1", "assistant", "alpha");
    await m.settle();
    await annotateMessage(m, "alpha", "1", "why alpha?");
    expect(flat(m)).toContain("Notes (1)");
    m.config.set((c) => ({ ...c, annotate: { ...c.annotate, enabled: false } }));
    await m.settle();
    m.config.set((c) => ({ ...c, annotate: { ...c.annotate, enabled: true } }));
    await m.settle();
    expect(flat(m)).not.toContain("Notes (1)");
  });

  it("keeps notes across an unrelated settings change while on", async () => {
    const m = await mountMenu();
    m.say("assistant-1", "assistant", "alpha");
    await m.settle();
    await annotateMessage(m, "alpha", "1", "why alpha?");
    m.config.set((c) => ({ ...c, annotate: { ...c.annotate, excerptLines: 5 } }));
    await m.settle();
    expect(flat(m)).toContain("Notes (1)");
  });
});

describe("annotating a change of the review page", () => {
  it("goes from the change's menu entry through the editor into the sent prompt", async () => {
    const annotations = createAnnotations();
    const feature: Feature = {
      id: "review-annotate",
      install(context) {
        const undo = [
          changesReviewFeature(),
          createContextMenuFeature({}),
          annotateFeature(annotations),
        ].map((f) => f.install(context));
        return () => undo.toReversed().forEach((u) => u());
      },
    };
    const m = await mountFeature(feature, ["transcript", "composer", "palette"], {
      columns: 140,
      rows: 40,
      shellRows: true,
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>TRANSCRIPT</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    });
    m.client.switchSession("s1");
    m.emit(
      { type: "message.started", sessionId: "s1", seq: 1, messageId: "m1", role: "assistant" },
      ...edit("e1", { path: "src/app.ts", diff: TWO_HUNKS }),
    );
    await m.settle();
    await m.actions.run(CHANGES_REVIEW_OPEN, "src/app.ts");
    await m.settle();
    await m.view.user.hover(m.view.getByText("new alpha", { exact: false }));
    await m.actions.run("contextmenu.open");
    await m.settle();
    await m.view.user.press(m.view.getByRole("menuitem", { name: "Annotate" }));
    m.client.flush();
    await m.settle();
    await m.view.user.type(m.view.getByRole("textbox", { name: "Your note" }), "rename this");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    const sent: string[] = [];
    const wired = withAnnotations(
      {
        send: (text: string) => {
          sent.push(text);
          return Promise.resolve({ ok: true });
        },
      } as never,
      {
        client: { get: () => ({ activeSessionId: "s1" }) } as never,
        config: m.config,
        annotations,
      },
    );
    await wired.send("done?");
    expect(sent[0]).toContain("Notes on earlier text (1):");
    expect(sent[0]).toContain("src/app.ts:10-12");
    expect(sent[0]).toContain("> +new alpha");
    expect(sent[0]).toContain("Note: rename this");
    await m.view.unmount();
  });
});
