import { afterEach, describe, expect, it } from "vitest";
import type {
  LibraryControl,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type { SessionForkLink } from "../../../../../apps/sypi/src/runtime/fork-control.ts";
import { mountFeature } from "../testing.tsx";
import { FakeLibrary, fixture } from "./harness.tsx";
import { LIBRARY_OPEN } from "../../../../../apps/sypi/src/features/library/ids.ts";
import { libraryFeature } from "../../../../../apps/sypi/src/features/library/index.tsx";

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

const link = (sessionId: string, parentSessionId: string, excerpt: string): SessionForkLink => ({
  sessionId,
  parentSessionId,
  messageId: "assistant-x",
  excerpt,
});

async function mount(
  count: number,
  links: readonly SessionForkLink[],
  settings: Record<string, Record<string, unknown>> = {},
) {
  const control = {
    library: new FakeLibrary(fixture(count)) as LibraryControl,
    fork: {
      fork: () => Promise.reject(new Error("not used")),
      links: () => Promise.resolve(links),
    },
  } as unknown as RuntimeControl;
  const m = await mountFeature(libraryFeature({ control }), ["transcript"], {
    // The rows under test are the list's: the preview would repeat the selected title.
    settings: { library: { preview: false }, ...settings },
    rows: 60,
    before: ({ slots }) => slots.declare("transcript", () => <span>TRANSCRIPT</span>),
  });
  unmounts.push(() => m.view.unmount());
  await m.actions.run(LIBRARY_OPEN);
  await m.settle();
  return { ...m, lines: () => m.view.frame().split("\n") };
}

describe("forks in the library", () => {
  // Newest first: s005 is on top, so s002 (a fork of s005) and s001 (a fork of s002) come under it.
  const links = [link("s002", "s005", "the first answer"), link("s001", "s002", "a later one")];

  it("words a handed-off session's line as a handoff, not a fork", async () => {
    const m = await mount(5, [{ ...link("s002", "s005", "Session 005"), messageId: "handoff" }]);
    const lines = m.lines();
    const at = lines.findIndex((line) => line.includes("Session 002"));
    expect(lines[at + 1]).toContain("handed off from “Session 005”");
    expect(m.view.frame()).not.toContain("forked from");
  });

  it("lists each fork under its parent with where it was forked from", async () => {
    const m = await mount(5, links);
    const lines = m.lines();
    const at = (title: string): number => lines.findIndex((line) => line.includes(title));
    expect(at("Session 005")).toBeLessThan(at("Session 002"));
    expect(at("Session 002")).toBeLessThan(at("Session 001"));
    // Session 004 and 003 are not forks: they follow the family instead of splitting it.
    expect(at("Session 001")).toBeLessThan(at("Session 004"));
    expect(lines[at("Session 002")]).toContain("└ Session 002");
    expect(lines[at("Session 002") + 1]).toContain("forked from “the first answer”");
    expect(lines[at("Session 001")]).toContain("  └ Session 001");
    expect(lines[at("Session 001") + 1]).toContain("forked from “a later one”");
    expect(lines[at("Session 004") + 1]).not.toContain("forked from");
  });

  it("lists every session on its own when nesting is off", async () => {
    const m = await mount(5, links, { fork: { nest: false } });
    const frame = m.view.frame();
    expect(frame).not.toContain("forked from");
    expect(frame).not.toContain("└");
    const order = ["005", "004", "003", "002", "001"].map((n) => frame.indexOf(`Session ${n}`));
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
  });

  it("words the line and the branch mark from the settings", async () => {
    const m = await mount(5, links, { fork: { forkedFrom: "from: {excerpt}", treeBranch: "↳ " } });
    const frame = m.view.frame();
    expect(frame).toContain("↳ Session 002");
    expect(frame).toContain("from: the first answer");
    expect(frame).not.toContain("forked from");
  });

  it("keeps a fork whose parent is archived or missing on its own", async () => {
    const m = await mount(3, [link("s002", "gone", "x")]);
    const row = m.lines().find((line) => line.includes("Session 002")) ?? "";
    expect(row).toContain("Session 002");
    expect(row).not.toContain("└");
  });

  it("scrolls to a fork far down a long library even though forks take two rows", async () => {
    const forks = Array.from({ length: 150 }, (_, index) =>
      link(`s${String(index + 1).padStart(3, "0")}`, "s300", "start"),
    );
    const m = await mount(300, forks);
    // Row 0 is Session 300, then its forks newest first: row 100 is Session 051.
    await m.view.user.keyboard("{ArrowDown}".repeat(100));
    await m.settle();
    const lines = m.lines();
    const at = lines.findIndex((line) => line.includes("Session 051"));
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toContain("forked from “start”");
  });
});
