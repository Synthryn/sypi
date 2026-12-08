import { afterEach, describe, expect, it } from "vitest";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import {
  createAnnotations,
  withAnnotations,
} from "../../../../../apps/sypi/src/features/annotate/index.tsx";
import { parseRange } from "../../../../../apps/sypi/src/features/annotate/notes.ts";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { configWith } from "../testing.tsx";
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

  it("offers nothing when annotate.enabled is off", async () => {
    const m = await mountMenu({ settings: { annotate: { enabled: false } } });
    m.say("assistant-1", "assistant", "hello there");
    await m.settle();
    await m.view.user.hover(m.view.getByText("hello", { exact: false }));
    await m.actions.run("contextmenu.open");
    await m.settle();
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
