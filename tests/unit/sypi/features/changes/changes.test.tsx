import { afterEach, describe, expect, it } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { changes } from "../../../../../apps/sypi/src/features/changes/index.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountFeature(changes, ["statusline", "sidebar.right"], {
    settings: { statusline: { left: "", right: "changes" }, ...settings },
  });
  statusline.install(m);
  mounted = m;
  m.client.switchSession("s1");
  m.emit({
    type: "message.started",
    sessionId: "s1",
    seq: 1,
    messageId: "m1",
    role: "assistant",
  });
  await m.settle();
  return m;
}

let seq = 10;
const edit = (id: string, input: object, ok = true, name = "edit") => [
  {
    type: "toolcall.started" as const,
    sessionId: "s1",
    seq: ++seq,
    messageId: "m1",
    toolCallId: id,
    name,
    input: JSON.stringify(input),
  },
  { type: "toolcall.finished" as const, sessionId: "s1", seq: ++seq, toolCallId: id, ok },
];

describe("files changed", () => {
  it("counts a write of whole content as lines added to its file", async () => {
    const m = await mount();
    m.emit(
      ...edit("w1", { path: "out.txt", mode: "create", content: "one\ntwo\n" }, true, "write"),
    );
    await m.settle();
    expect(m.view.frame()).toContain("out.txt +2 -0");
  });

  it.each([
    ["old and new text", (oldText: string, newText: string) => ({ oldText, newText })],
    [
      "a search/replace block",
      (before: string, after: string) => ({
        replacement: `<<<<<<< SEARCH\n${before}\n=======\n${after}\n>>>>>>> REPLACE`,
      }),
    ],
  ])("counts only the lines that differ in an edit given as %s", async (_form, input) => {
    const m = await mount();
    const lines = Array.from({ length: 33 }, (_, i) => `line ${i}`);
    const after = lines.map((line, i) => (i === 4 || i === 20 ? `${line} changed` : line));
    m.emit(...edit("c1", { path: "notes.txt", ...input(lines.join("\n"), after.join("\n")) }));
    await m.settle();
    expect(m.view.frame()).toContain("notes.txt +2 -2");
  });

  it("is absent until an edit finishes, then lists each file and sums per file in first-seen order", async () => {
    const m = await mount();
    expect(m.view.frame()).not.toContain("Changes");
    m.emit(
      ...edit("c1", { path: "src/a.ts", oldText: "one\ntwo", newText: "uno\ndos\ntres" }),
      ...edit("c2", { path: "b.ts", oldText: "x", newText: "y" }),
      ...edit("c3", { path: "src/a.ts", oldText: "t", newText: "u" }),
    );
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("2 files +5 -4");
    expect(frame).toContain("Changes 2");
    expect(frame).toContain("src/a.ts +4 -3");
    expect(frame).toContain("b.ts +1 -1");
    expect(frame.indexOf("src/a.ts +4")).toBeLessThan(frame.indexOf("b.ts +1"));
  });

  it("counts a unified diff per file under its own header and ignores failed edits", async () => {
    const m = await mount();
    m.emit(
      ...edit("c1", {
        path: "ignored",
        diff: "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1,2 @@\n-a\n+b\n+c\n--- a/y.ts\n+++ b/y.ts\n@@ -1 +1 @@\n-d\n+e",
      }),
      ...edit("c2", { path: "z.ts", oldText: "q", newText: "r" }, false),
    );
    await m.settle();
    expect(m.view.frame()).toContain("x.ts +2 -1");
    expect(m.view.frame()).toContain("y.ts +1 -1");
    expect(m.view.frame()).not.toContain("z.ts");
  });

  it("words the segment, title and rows from settings, lists at most maxRows and can leave the sidebar", async () => {
    const m = await mount({
      changes: {
        segment: "{files} touched",
        title: "Edited",
        row: "{added}/{removed} {path}",
        maxRows: 1,
        more: "and {n} others",
      },
    });
    m.emit(
      ...edit("c1", { path: "a.ts", oldText: "x", newText: "y" }),
      ...edit("c2", { path: "b.ts", oldText: "x", newText: "y" }),
    );
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("2 touched");
    expect(frame).toContain("Edited");
    expect(frame).toContain("1/1 a.ts");
    expect(frame).not.toContain("1/1 b.ts");
    expect(frame).toContain("and 1 others");
    m.config.set(
      configWith({
        statusline: { left: "", right: "changes" },
        changes: { inSidebar: false, segment: "" },
      }),
    );
    await m.settle();
    expect(m.view.frame().trim()).toBe("");
  });

  it("opens the review page from the heading or from a file, when one is offered", async () => {
    const m = await mount();
    const opened: (string | undefined)[] = [];
    m.actions.register({
      id: "changes.review",
      title: "review",
      run: (argument) => void opened.push(argument),
    });
    m.emit(
      ...edit("c1", { path: "src/a.ts", oldText: "x", newText: "y" }),
      ...edit("c2", { path: "b.ts", oldText: "x", newText: "y" }),
    );
    await m.settle();
    await m.view.user.press(m.view.getByText("b.ts +1 -1"));
    await m.view.user.press(m.view.getByText("Changes 2"));
    expect(opened).toEqual(["b.ts", undefined]);
  });
});
