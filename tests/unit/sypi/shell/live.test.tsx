import { describe, expect, it } from "vitest";
import { lineOf, installLiveClock, waiting } from "./live-client.tsx";
import { columnOf } from "./testing.tsx";

installLiveClock();

describe("the live fixture through the whole shell", () => {
  it("says the run needs approval, not idle, while the fixture waits for approval", async () => {
    const t = await waiting({ columns: 120, rows: 36 });
    expect(t.view.frame()).toContain("needs approval");
    expect(t.view.frame()).not.toContain("idle");
  });

  it("at 120 columns the todos live in the sidebar and the transcript keeps its tail", async () => {
    const t = await waiting({ columns: 120, rows: 36 }, { tools: { collapsedRead: false } });
    const frame = t.view.frame();
    expect(columnOf(frame, "Todos 0/3")).toBeGreaterThan(80);
    expect(frame).toContain("\u25ba Read src/app.ts");
    expect(frame).toContain("\u25be \u2261 read");
    expect(frame).not.toContain("Jump to live");
    expect(lineOf(frame, "Permission needed")).toBeGreaterThan(lineOf(frame, "\u25be \u2261 read"));
  });

  it("todosInSidebar=false puts the stack above the composer instead", async () => {
    const t = await waiting({ columns: 120, rows: 36 }, { layout: { todosInSidebar: false } });
    const frame = t.view.frame();
    // In the conversation column, left of the right rail the todos otherwise fill.
    expect(columnOf(frame, "Todos 0/3")).toBeLessThan(80);
    expect(lineOf(frame, "Todos 0/3")).toBeLessThan(lineOf(frame, "Permission needed"));
  });

  it("at 40 columns the stack is one summary line and the approval stays reachable", async () => {
    const t = await waiting({ columns: 40, rows: 36 }, { tools: { collapsedRead: false } });
    const frame = t.view.frame();
    expect(frame).toContain("Todos 0/3");
    expect(frame).not.toContain("Change the greeting");
    expect(frame.split("\n").find((line) => line.includes("Todos 0/3"))).toContain("Read src/app");
    expect(frame).toContain("Permission needed");
    expect(frame).not.toContain("Jump to live");
    // The open read card is only its excerpt now, and the transcript still ends on its tail.
    expect(frame).toContain("show 9 more rows");
  });

  it("todoSummaryBelowColumns decides where the summary gives way to the full stack", async () => {
    const t = await waiting({ columns: 40, rows: 40 }, { layout: { todoSummaryBelowColumns: 30 } });
    expect(t.view.frame()).toContain("Change the greeting");
  });

  it("a larger minimum transcript height pushes the approval panel down", async () => {
    const small = await waiting({ columns: 60, rows: 30 }, { layout: { minTranscriptRows: 2 } });
    const large = await waiting({ columns: 60, rows: 30 }, { layout: { minTranscriptRows: 20 } });
    expect(lineOf(large.view.frame(), "Permission needed")).toBeGreaterThan(
      lineOf(small.view.frame(), "Permission needed"),
    );
  });

  it("at 80x30 the approval's answers stay on screen while its arguments scroll", async () => {
    const t = await waiting({ columns: 80, rows: 30 });
    const frame = t.view.frame();
    expect(frame).toContain("Allow once");
    expect(frame).toContain("Deny");
  });
});
