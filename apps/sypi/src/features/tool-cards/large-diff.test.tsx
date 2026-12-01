import { afterEach, describe, expect, it } from "vitest";
import { mount, numbered, rowWith, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const edit = (lines: number) => ({
  id: "c1",
  name: "edit",
  input: JSON.stringify({
    path: "src/app.ts",
    oldText: numbered(lines, "old"),
    newText: numbered(lines, "new"),
  }),
  ok: true,
});

describe("large diffs", () => {
  it("a diff over the limit shows a summary and an open button instead of its lines", async () => {
    const m = await mount([edit(30)]);
    const frame = m.view.frame();
    expect(frame).toContain("30 added, 30 removed");
    expect(frame).toContain("open diff");
    expect(frame).not.toContain("old 1");
  });

  it("a diff within the limit stays in the card", async () => {
    const m = await mount([edit(10)]);
    expect(m.view.frame()).toContain("- old 1");
    expect(m.view.frame()).not.toContain("open diff");
  });

  it("the open button shows the whole diff full screen, split on demand, and Esc closes it", async () => {
    const m = await mount([edit(30)]);
    await m.view.user.press(m.view.getByRole("button", { name: /open diff/ }));
    await m.settle();
    let frame = m.view.frame();
    expect(frame).toContain("- old 1");
    expect(frame).toContain("unified");
    expect(rowWith(frame, "old 1")).not.toContain("new 1");
    await m.view.user.press(m.view.getByRole("button", { name: /split/ }));
    await m.settle();
    expect(rowWith(m.view.frame(), "old 1")).toContain("new 1");
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    frame = m.view.frame();
    expect(frame).not.toContain("unified");
    expect(frame).toContain("open diff");
  });

  it("diff.modalLines moves the limit and 0 turns the modal off", async () => {
    const raised = await mount([edit(30)], { diff: { modalLines: 500 } });
    expect(raised.view.frame()).toContain("- old 1");
    expect(raised.view.frame()).not.toContain("open diff");
    await unmountCards();
    const off = await mount([edit(30)], { diff: { modalLines: 0 } });
    expect(off.view.frame()).not.toContain("open diff");
  });

  it("the button labels and summary are settings", async () => {
    const m = await mount([edit(30)], {
      diff: { openLabel: "view all", summary: "{added}+ {removed}-" },
    });
    expect(m.view.frame()).toContain("30+ 30-");
    expect(m.view.frame()).toContain("view all");
  });

  it("the full-screen view is titled by its own setting, not by the open button's label", async () => {
    const m = await mount([edit(30)], { diff: { modalTitle: "Whole diff" } });
    await m.view.user.press(m.view.getByRole("button", { name: /open diff/ }));
    await m.settle();
    expect(m.view.frame()).toContain("Whole diff");
  });
});
