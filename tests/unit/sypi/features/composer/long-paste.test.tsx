import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mount, type Mounted } from "./harness.tsx";

const FIELD_BYTES = 16_384;
const paste = (text: string): string => `\u001b[200~${text}\u001b[201~`;
const lines = (count: number): string =>
  Array.from({ length: count }, (_, i) => `line ${i} of a long log`).join("\n");
const long = lines(5_000);

// A SyTUI with this module offers the app the whole paste; the published alpha cuts it first.
const offersWhole = existsSync(
  join(dirname(fileURLToPath(import.meta.resolve("@synthryn/sytui"))), "paste-text.d.ts"),
);

const noMenu = { composer: { pasteMenuLines: 0 } };

async function withComposer(
  settings: Record<string, Record<string, unknown>>,
  run: (m: Mounted) => Promise<void>,
): Promise<void> {
  const m = await mount(settings, { columns: 100 });
  try {
    await run(m);
  } finally {
    await m.view.unmount();
  }
}

/** Pastes `text` and waits for `shown`: the terminal hands a long paste over in parts, over several frames. */
const pasteAnd = async (m: Mounted, text: string, shown: RegExp): Promise<void> => {
  await m.view.user.keyboard(paste(text));
  await m.view.findByText(shown);
};

const send = async (m: Mounted): Promise<string> => {
  await m.view.user.keyboard("{Enter}");
  await m.settle();
  expect(m.sent).toHaveLength(1);
  return m.sent[0] ?? "";
};

describe.runIf(offersWhole)("a paste longer than the field, offered whole", () => {
  it("is sent in full, where the caret was", async () => {
    await withComposer(noMenu, async (m) => {
      await m.view.user.keyboard("ab{ArrowLeft}");
      await pasteAnd(m, long, /Pasted 5000 lines/u);
      expect(m.view.frame()).not.toContain("cut at 16 KB");
      expect(await send(m)).toBe(`a${long}b`);
    });
  });

  it("goes through the paste menu in full", async () => {
    await withComposer({}, async (m) => {
      await pasteAnd(m, long, /Keep as chip/u);
      await m.view.user.keyboard("{Enter}");
      await m.settle();
      expect(await send(m)).toBe(long);
    });
  });
});

describe.runIf(!offersWhole)("a paste longer than the field, cut on the way in", () => {
  it("says so in the box and on the chip", async () => {
    await withComposer(noMenu, async (m) => {
      await pasteAnd(m, long, /\(cut at 16 KB\)/u);
      expect(m.view.frame()).toContain("Only the first 16 KB of this paste arrived");
      expect(m.view.frame()).not.toContain("chips are sent in full");
    });
  });

  it("says so when the cut falls inside a wide character", async () => {
    await withComposer(noMenu, async (m) => {
      await pasteAnd(m, `a${"漢".repeat(9_000)}`, /\(cut at 16 KB\)/u);
      expect(m.view.frame()).toContain("(cut at 16 KB)");
    });
  });
});

describe("text the field cannot hold", () => {
  it("stays a chip, sent whole, when a fence or opening the chip would lose its end", async () => {
    await withComposer({}, async (m) => {
      const text = lines(2_000).slice(0, FIELD_BYTES - 4);
      await pasteAnd(m, text, /Keep as chip/u);
      await m.view.user.keyboard("{Alt>}f{/Alt}");
      await m.settle();
      expect(m.view.frame()).toContain("Too long for the message box");
      const row = m.view
        .frame()
        .split("\n")
        .findIndex((line) => line.includes("Pasted "));
      const column = m.view.frame().split("\n")[row]?.indexOf("Pasted ") ?? -1;
      await m.view.user.pointer({ column: column + 1, row, action: "click" });
      await m.settle();
      expect(m.view.frame()).toContain("Pasted ");
      const sent = await send(m);
      expect(sent.startsWith("```")).toBe(true);
      expect(sent).toContain(text);
    });
  });

  it("leaves an ordinary paste unmarked and whole", async () => {
    await withComposer(noMenu, async (m) => {
      const text = lines(300);
      await pasteAnd(m, text, /Pasted 300 lines/u);
      expect(m.view.frame()).not.toContain("cut at 16 KB");
      expect(m.view.frame()).not.toContain("Only the first 16 KB");
      expect(await send(m)).toBe(text);
    });
  });
});
