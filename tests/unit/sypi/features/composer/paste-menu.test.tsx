import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mount } from "./harness.tsx";
import {
  fenced,
  guessLanguage,
  quoted,
  saveToScratch,
  scratchFolder,
} from "../../../../../apps/sypi/src/features/composer/paste-menu.ts";

const paste = (text: string): string => `\u001b[200~${text}\u001b[201~`;
const text = Array.from({ length: 12 }, (_, i) => `const row${i + 1} = ${i};`).join("\n");

const before = process.env["SYPI_HOME"];
let home = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sypi-paste-"));
  process.env["SYPI_HOME"] = home;
});
afterEach(() => {
  if (before === undefined) delete process.env["SYPI_HOME"];
  else process.env["SYPI_HOME"] = before;
});

const scratch = (): string => join(home, "scratch", "s1");

describe("paste menu text", () => {
  it("fences with a fence longer than any backticks inside, guessing the language", () => {
    expect(guessLanguage(text)).toBe("ts");
    expect(fenced("a ```` b")).toBe("`````\na ```` b\n`````");
    expect(fenced(text).startsWith("```ts\n")).toBe(true);
  });

  it("tags the quoted block with its line count", () => {
    expect(quoted("a\nb\n")).toBe('<pasted-text lines="3">\na\nb\n</pasted-text>');
  });

  it("writes only under the session's scratch folder, named after the content", async () => {
    expect(scratchFolder("../x/y", home)).toBe(join(home, "scratch", ".._x_y"));
    const reference = await saveToScratch("hello", "s1", home);
    const file = reference.slice(1);
    expect(file.startsWith(scratch())).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("hello\n");
  });
});

describe("paste menu in the composer", () => {
  const open = async (settings: Record<string, Record<string, unknown>> = {}) => {
    const m = await mount(settings);
    m.client.switchSession("s1");
    await m.view.user.keyboard(paste(text));
    return m;
  };

  it("asks before the paste is in the draft; Enter keeps the chip once, a second Enter sends it in full", async () => {
    const m = await open();
    try {
      expect(m.view.frame()).toContain("Keep as chip");
      // Held back: no chip, no mark and no text in the input yet.
      expect(m.view.frame()).not.toContain("Pasted 12 lines");
      expect(m.view.frame()).not.toContain("row1");
      await m.view.user.keyboard("{Enter}");
      await m.settle();
      expect(m.view.frame()).not.toContain("Keep as chip");
      // The chip is the only sign of the paste: the input line holds no second copy of its words.
      expect(m.view.frame().split("Pasted 12 lines").length).toBe(2);
      await m.view.user.keyboard("{Enter}");
      expect(m.sent).toEqual([text]);
    } finally {
      await m.view.unmount();
    }
  });

  it("is off at 0 and below the threshold", async () => {
    const off = await open({ composer: { pasteMenuLines: 0 } });
    try {
      expect(off.view.frame()).not.toContain("Keep as chip");
      expect(off.view.frame()).toContain("Pasted 12 lines");
    } finally {
      await off.view.unmount();
    }
    const high = await open({ composer: { pasteMenuLines: 20 } });
    try {
      expect(high.view.frame()).not.toContain("Keep as chip");
    } finally {
      await high.view.unmount();
    }
  });

  it("a lower menu threshold collapses and offers the menu", async () => {
    const m = await mount({ composer: { pasteMenuLines: 4 } });
    try {
      await m.view.user.keyboard(paste("a\nb\nc\nd"));
      expect(m.view.frame()).toContain("Keep as chip");
      await m.view.user.keyboard("{Escape}");
      expect(m.view.frame()).toContain("Pasted 4 lines");
    } finally {
      await m.view.unmount();
    }
  });

  it("Alt+F makes a code block and Alt+Q a tagged block", async () => {
    const f = await open();
    try {
      await f.view.user.keyboard("{Alt>}f{/Alt}");
      await f.settle();
      expect(f.view.frame()).not.toContain("Keep as chip");
      await f.view.user.keyboard("{Enter}");
      expect(f.sent).toEqual(["```ts\n" + text + "\n```"]);
    } finally {
      await f.view.unmount();
    }
    const q = await open();
    try {
      await q.view.user.keyboard("{Alt>}q{/Alt}");
      await q.settle();
      await q.view.user.keyboard("{Enter}");
      expect(q.sent).toEqual([`<pasted-text lines="12">\n${text}\n</pasted-text>`]);
    } finally {
      await q.view.unmount();
    }
  });

  it("arrows then Enter pick a row, and Esc keeps the chip", async () => {
    const m = await open();
    try {
      await m.view.user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
      await m.settle();
      await m.view.user.keyboard("{Enter}");
      expect(m.sent[0]?.startsWith("<pasted-text")).toBe(true);
    } finally {
      await m.view.unmount();
    }
    const e = await open();
    try {
      await e.view.user.keyboard("{Escape}");
      await e.settle();
      expect(e.view.frame()).not.toContain("Keep as chip");
      expect(e.view.frame()).toContain("Pasted 12 lines");
    } finally {
      await e.view.unmount();
    }
  });

  it("tapping a row picks it", async () => {
    const m = await open();
    try {
      await m.view.user.press(m.view.getByRole("button", { name: "Insert as text" }));
      await m.settle();
      expect(m.view.frame()).not.toContain("Pasted");
      expect(m.view.frame()).toContain("row1");
    } finally {
      await m.view.unmount();
    }
  });

  it("saving writes the file only on the pick, under the session scratch folder", async () => {
    const m = await open();
    try {
      expect(existsSync(scratch())).toBe(false);
      await m.view.user.keyboard("{Alt>}s{/Alt}");
      for (let i = 0; i < 20 && !existsSync(scratch()); i += 1) {
        await new Promise((done) => setTimeout(done, 10));
      }
      await m.settle();
      // The draft shows the file's short name as a chip, not the long path; the path goes out on send.
      expect(m.view.frame()).toContain("Saved paste-");
      expect(m.view.frame()).not.toContain(scratch());
      await m.view.user.keyboard("{Enter}");
      const sent = m.sent[0] ?? "";
      expect(sent.startsWith(`@${scratch()}`)).toBe(true);
      expect(readFileSync(sent.slice(1), "utf8")).toBe(`${text}\n`);
    } finally {
      await m.view.unmount();
    }
  });

  it("the raw paste key inserts the next paste as plain text, with no chip or menu", async () => {
    const m = await mount();
    try {
      await m.view.user.keyboard("{Alt>}u{/Alt}");
      await m.view.user.keyboard(paste(text));
      expect(m.view.frame()).not.toContain("Pasted");
      expect(m.view.frame()).not.toContain("Keep as chip");
      await m.view.user.keyboard("{Enter}");
      expect(m.sent).toEqual([text]);
    } finally {
      await m.view.unmount();
    }
  });
});
