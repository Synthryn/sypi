import { afterEach, describe, expect, it } from "vitest";
import { selectChanges } from "../../../../../apps/sypi/src/features/changes/model.ts";
import { selectReview } from "../../../../../apps/sypi/src/features/changes-review/model.ts";
import { TWO_HUNKS, mountReview, type MountedReview } from "./harness.tsx";

let mounted: MountedReview | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const sideBySide = (frame: string): boolean =>
  frame.split("\n").some((row) => row.includes("old alpha") && row.includes("new alpha"));

const EDITS = [
  ["c1", { path: "src/app.ts", diff: TWO_HUNKS }],
  ["c2", { path: "docs/readme.md", oldText: "before text", newText: "after text\nmore" }],
] as const;

async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  options: { files?: Record<string, string>; columns?: number; annotate?: boolean } = {},
) {
  mounted = await mountReview(EDITS, { settings, ...options });
  await mounted.open();
  return mounted;
}

describe("review page", () => {
  it("replaces the transcript with every changed file, its counts and the selected file's changes", async () => {
    const m = await mount();
    const frame = m.flat();
    expect(frame).not.toContain("TRANSCRIPT");
    expect(frame).not.toContain("COMPOSER");
    expect(frame).toContain("Review changes");
    expect(frame).toContain("2 files +4 -2");
    expect(frame).toContain("src/app.ts +2 -1");
    expect(frame).toContain("docs/readme.md +2 -1");
    expect(frame).toContain("Change 1 of 2");
    expect(frame).toContain("new alpha");
    expect(frame).toContain("added beta");
    expect(frame).not.toContain("after text");
  });

  it("starts on the file the sidebar names and says so when nothing changed", async () => {
    mounted = await mountReview(EDITS);
    await mounted.open("docs/readme.md");
    expect(mounted.flat()).toContain("after text");
    await mounted.unmount();
    mounted = await mountReview([]);
    await mounted.open();
    expect(mounted.flat()).toContain("No file has been changed in this session yet.");
  });

  it("moves between files with n and p and between changes with j and k, across file borders", async () => {
    const m = await mount();
    await m.keys("n");
    expect(m.flat()).toContain("after text");
    await m.keys("p");
    await m.keys("c");
    expect(m.fakes.copied.at(-1)).toContain("old alpha");
    await m.keys("j");
    await m.keys("c");
    expect(m.fakes.copied.at(-1)).toContain("added beta");
    await m.keys("j");
    await m.keys("c");
    expect(m.fakes.copied.at(-1)).toContain("before text");
    await m.keys("k");
    await m.keys("c");
    expect(m.fakes.copied.at(-1)).toContain("added beta");
  });

  it("keeps a change and takes the keep back, counting kept changes in the summary", async () => {
    const m = await mount();
    await m.keys("y");
    expect(m.flat()).toContain("1 of 3 changes kept");
    expect(m.flat()).toContain("Kept");
    await m.keys("y");
    expect(m.flat()).toContain("0 of 3 changes kept");
  });

  it("leaves a reverted change reverted when Keep or Revert is pressed again", async () => {
    const m = await mount({}, { files: { "src/app.ts": "keep one\nnew alpha\nkeep two\n" } });
    await m.keys("r");
    await m.keys("r");
    await m.keys("y");
    await m.keys("r");
    expect(m.flat()).toMatch(/Change 1 of 2 ▐Reverted▌/u);
    expect(m.flat()).toContain("0 of 3 changes kept");
    expect(m.flat()).not.toContain("Revert refused");
  });

  it("copies the change as a diff, with its header", async () => {
    const m = await mount();
    await m.keys("c");
    expect(m.fakes.copied).toEqual([
      "@@ -10,3 +10,3 @@\n keep one\n-old alpha\n+new alpha\n keep two",
    ]);
    expect(m.flat()).toContain("Copied the change.");
  });

  it("opens the file at the first line of the change, or at the top when that setting is off", async () => {
    const m = await mount();
    await m.keys("j");
    await m.keys("o");
    expect(m.fakes.editors).toEqual(["src/app.ts:40"]);
    await m.unmount();
    mounted = await mountReview(EDITS, { settings: { changesReview: { openAtLine: false } } });
    await mounted.open();
    await mounted.keys("o");
    expect(mounted.fakes.editors).toEqual(["src/app.ts"]);
  });

  it("puts the change into the prompt and closes the page to ask for a rework", async () => {
    const m = await mount();
    await m.keys("a");
    expect(m.draft()).toContain("Please rework this change in src/app.ts at line 10");
    expect(m.draft()).toContain("-old alpha\n+new alpha");
    expect(m.flat()).toContain("COMPOSER");
    expect(m.flat()).not.toContain("Change 1 of 2");
  });

  it("pins a note to the selected change by key, naming the file lines of what the change shows", async () => {
    const m = await mount({}, { annotate: true });
    await m.keys("m");
    expect(m.fakes.annotated).toHaveLength(1);
    expect(JSON.parse(m.fakes.annotated[0] ?? "")).toEqual({
      where: "src/app.ts",
      lines: [" keep one", "-old alpha", "+new alpha", " keep two"],
      numbers: [10, null, 11, 12],
    });
  });

  it("annotates the change its own button sits on and hides the button when settings turn it off", async () => {
    const m = await mount({}, { annotate: true });
    const hits = m.view
      .frame()
      .split("\n")
      .flatMap((row, at) =>
        row.includes("Annotate") ? [{ row: at, column: row.indexOf("Annotate") + 1 }] : [],
      );
    expect(hits).toHaveLength(2);
    const second = hits[1] as { row: number; column: number };
    await m.view.user.pointer({ ...second, action: "down" });
    await m.view.user.pointer({ ...second, action: "up" });
    await m.settle();
    expect(JSON.parse(m.fakes.annotated[0] ?? "").lines).toEqual([" tail", "+added beta", " end"]);
    await m.unmount();
    const off = await mount({ annotate: { enabled: false } }, { annotate: true });
    expect(off.flat()).not.toContain("Annotate");
    await off.keys("m");
    expect(off.fakes.annotated).toEqual([]);
  });

  it("closes on Escape and on the Close button", async () => {
    const m = await mount();
    await m.keys("{Escape}");
    expect(m.flat()).toContain("TRANSCRIPT");
    await m.open();
    await m.view.user.press(m.view.getByRole("button", { name: "Close" }));
    await m.settle();
    expect(m.flat()).toContain("TRANSCRIPT");
  });

  it("applies a button to the change it sits on, not the selected one", async () => {
    const m = await mount();
    const rows = m.view.frame().split("\n");
    const hits = rows.flatMap((row, at) =>
      row.includes("Copy") ? [{ row: at, column: row.indexOf("Copy") + 1 }] : [],
    );
    expect(hits).toHaveLength(2);
    await m.view.user.pointer({ ...(hits[1] as { row: number; column: number }), action: "down" });
    await m.view.user.pointer({ ...(hits[1] as { row: number; column: number }), action: "up" });
    await m.settle();
    expect(m.fakes.copied.at(-1)).toContain("added beta");
  });
});

describe("counts", () => {
  it("add up to the sidebar's totals for the same edits", async () => {
    const m = await mount();
    const listed = selectChanges(m.client.get());
    const reviewed = selectReview(m.client.get());
    expect(reviewed.map(({ path, added, removed }) => ({ path, added, removed }))).toEqual(
      listed.map(({ path, added, removed }) => ({ path, added, removed })),
    );
  });
});

const APP = "keep one\nnew alpha\nkeep two\nmid\ntail\nadded beta\nend\n";

describe("revert", () => {
  it("asks first, then undoes only the selected change of two and marks it reverted", async () => {
    const m = await mount({}, { files: { "src/app.ts": APP } });
    await m.keys("r");
    expect(m.flat()).toContain("Press r again to write the file");
    expect(m.file("src/app.ts")).toBe(APP);
    await m.keys("r");
    expect(m.file("src/app.ts")).toBe(
      "keep one\nold alpha\nkeep two\nmid\ntail\nadded beta\nend\n",
    );
    expect(m.flat()).toMatch(/Change 1 of 2 ▐Reverted▌/u);
  });

  it("asks on the first Revert click and writes the file on the second", async () => {
    mounted = await mountReview(EDITS, { files: { "docs/readme.md": "after text\nmore" } });
    await mounted.open("docs/readme.md");
    const revert = mounted.view.getByRole("button", { name: "Revert" });
    await mounted.view.user.press(revert);
    expect(mounted.flat()).toContain("Press r again to write the file");
    expect(mounted.file("docs/readme.md")).toBe("after text\nmore");
    await mounted.view.user.press(revert);
    expect(mounted.file("docs/readme.md")).toBe("before text");
  });

  it("reverting the last remaining change restores the file as it was", async () => {
    const m = await mount({}, { files: { "src/app.ts": APP } });
    await m.keys("r");
    await m.keys("r");
    await m.keys("j");
    await m.keys("r");
    await m.keys("r");
    expect(m.file("src/app.ts")).toBe("keep one\nold alpha\nkeep two\nmid\ntail\nend\n");
    expect(m.flat()).toMatch(/Change 2 of 2 ▐Reverted▌/u);
  });

  it("refuses, writing nothing, when the file changed since the edit", async () => {
    const m = await mount({}, { files: { "src/app.ts": APP } });
    m.write("src/app.ts", "somebody else rewrote this\n");
    await m.keys("r");
    expect(m.flat()).toContain("Revert refused: src/app.ts: the file changed since the edit");
    expect(m.file("src/app.ts")).toBe("somebody else rewrote this\n");
  });

  it("refuses the confirming press when the file changed after the first press", async () => {
    const m = await mount({}, { files: { "src/app.ts": APP } });
    await m.keys("r");
    m.write("src/app.ts", `${APP}appended later\n`);
    await m.keys("r");
    expect(m.flat()).toContain("the file changed while you decided");
    expect(m.file("src/app.ts")).toBe(`${APP}appended later\n`);
  });

  it("asks again for another change instead of writing on the first press", async () => {
    const m = await mount({}, { files: { "src/app.ts": APP } });
    await m.keys("r");
    await m.keys("j");
    await m.keys("r");
    expect(m.file("src/app.ts")).toBe(APP);
    expect(m.flat()).toContain("Press r again");
  });

  it("asks again after moving away and back, instead of writing on the second r", async () => {
    const m = await mount({}, { files: { "src/app.ts": APP } });
    await m.keys("r");
    await m.keys("j");
    await m.keys("k");
    await m.keys("r");
    expect(m.file("src/app.ts")).toBe(APP);
    expect(m.flat()).toContain("Press r again");
  });

  it("refuses a file that is gone or outside the workspace", async () => {
    mounted = await mountReview([["c1", { path: "../escape.ts", oldText: "a", newText: "b" }]]);
    await mounted.open();
    await mounted.keys("r");
    expect(mounted.flat()).toContain("outside the workspace");
    await mounted.unmount();
    mounted = await mountReview([["c1", { path: "gone.ts", oldText: "a", newText: "b" }]]);
    await mounted.open();
    await mounted.keys("r");
    expect(mounted.flat()).toContain("the file no longer exists");
  });

  it("refuses a change of removed lines only, which has nothing to find it by", async () => {
    mounted = await mountReview([["c1", { path: "a.ts", oldText: "gone line", newText: "" }]], {
      files: { "a.ts": "x\n" },
    });
    await mounted.open();
    await mounted.keys("r");
    expect(mounted.flat()).toContain("cannot be reverted safely");
    expect(mounted.file("a.ts")).toBe("x\n");
  });

  it("takes its confirm question from settings", async () => {
    const m = await mount(
      { changesReview: { revertConfirm: "Really undo {path}? ({key})" } },
      { files: { "src/app.ts": APP } },
    );
    await m.keys("r");
    expect(m.flat()).toContain("Really undo src/app.ts? (r)");
  });
});

describe("revert of a whole-file edit", () => {
  it("is refused: the edit kept no old text, so the lines would all be removed", async () => {
    mounted = await mountReview(
      [["c1", { path: "a.ts", expectedRevision: "r", replacement: "line one\nline two\n" }]],
      { files: { "a.ts": "line one\nline two\n" } },
    );
    await mounted.open();
    expect(mounted.flat()).toContain("line two");
    await mounted.keys("r");
    expect(mounted.file("a.ts")).toBe("line one\nline two\n");
    expect(mounted.flat()).toContain("replaced the whole file");
  });
});

describe("settings", () => {
  it("leaves out an action that is turned off and says so when its key is pressed", async () => {
    const m = await mount({ changesReview: { allowRevert: false, allowCopy: false } });
    expect(m.flat()).not.toContain("Revert");
    expect(m.flat()).not.toContain("Copy");
    expect(m.flat()).toContain("Keep");
    await m.keys("r");
    expect(m.flat()).toContain("Revert is turned off in settings.");
  });

  it("hides the file list when it is off", async () => {
    const withList = await mount();
    expect(withList.flat()).toContain("Files");
    await withList.unmount();
    mounted = await mountReview(EDITS, { settings: { changesReview: { showFileList: false } } });
    await mounted.open();
    expect(mounted.flat()).not.toContain("Files");
    expect(mounted.flat()).toContain("src/app.ts");
  });

  it("folds a kept change to one line when asked, leaving the selected change open", async () => {
    const m = await mount({ changesReview: { foldKept: true } });
    await m.keys("y");
    await m.keys("j");
    expect(m.flat()).toContain("Kept: src/app.ts change 1");
    expect(m.flat()).not.toContain("new alpha");
    expect(m.flat()).toContain("added beta");
  });

  it("draws old and new side by side only when the layout asks for it, or auto and wide enough", async () => {
    for (const [layout, columns, expected] of [
      ["unified", 160, false],
      ["split", 160, true],
      ["auto", 160, true],
      ["auto", 90, false],
    ] as const) {
      mounted = await mountReview(EDITS, { settings: { changesReview: { layout } }, columns });
      await mounted.open();
      expect(sideBySide(mounted.view.frame())).toBe(expected);
      await mounted.unmount();
      mounted = undefined;
    }
  });

  it("keeps the action buttons on one line, as keys, when the changes are narrow, and by setting", async () => {
    for (const [columns, setting, words] of [
      [140, 80, true],
      [70, 80, false],
      [140, 200, false],
    ] as const) {
      mounted = await mountReview(EDITS, {
        settings: { changesReview: { compactActionsBelow: setting } },
        columns,
      });
      await mounted.open();
      const row = mounted.view
        .frame()
        .split("\n")
        .find((line) => line.includes("Change 1 of 2"));
      expect(row?.includes("Revert")).toBe(words);
      expect(row?.replaceAll(/[\s▐▌]+/gu, " ").includes("y r c o a") ?? false).toBe(!words);
      await mounted.unmount();
      mounted = undefined;
    }
  });

  it("turns the page off: the command refuses and an open page closes", async () => {
    const m = await mount();
    m.config.set((c) => ({ ...c, changesReview: { ...c.changesReview, enabled: false } }));
    await m.settle();
    expect(m.flat()).toContain("TRANSCRIPT");
    const result = await m.actions.run("changes.review");
    expect(result).toMatchObject({ ok: false });
  });

  it("renames the heading and the keys from settings", async () => {
    const m = await mount({
      changesReview: { title: "Inspect edits", keyKeep: "k", keyPrevHunk: "u" },
    });
    expect(m.flat()).toContain("Inspect edits");
    await m.keys("k");
    expect(m.flat()).toContain("1 of 3 changes kept");
  });
});
