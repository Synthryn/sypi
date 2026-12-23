import { afterEach, describe, expect, it } from "vitest";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mount, seed } from "./harness.tsx";
import { PROMPT_SEARCH } from "../../../../../apps/sypi/src/features/prompt-history/ids.ts";
import { eventually } from "../../../../helpers/eventually.ts";

type Mounted = Awaited<ReturnType<typeof mount>>;
const open: Mounted[] = [];
afterEach(async () => {
  for (const m of open.splice(0)) await m.view.unmount();
});
async function start(options: Parameters<typeof mount>[0] = {}): Promise<Mounted> {
  const m = await mount(options);
  open.push(m);
  return m;
}
const draft = (m: Mounted): string => selectDraft(m.client.get(), "s1");
const rows = (frame: string, text: string): number =>
  frame.split("\n").filter((line) => line.includes(text)).length;

describe("prompt search", () => {
  it("lists this session's prompts newest first and narrows them as you type", async () => {
    const m = await start();
    await m.actions.run(PROMPT_SEARCH);
    await m.settle();
    const all = m.frame();
    expect(all).toContain("Prompt history");
    expect(all.indexOf("add a dark mode toggle")).toBeLessThan(all.indexOf("fix the login bug"));
    await m.keys("lgn");
    expect(m.frame()).toContain("fix the login bug");
    expect(m.frame()).not.toContain("add a dark mode toggle");
  });

  it("Enter puts the highlighted prompt in the composer and closes the search", async () => {
    const m = await start();
    await m.actions.run(PROMPT_SEARCH);
    await m.settle();
    await m.keys("{ArrowDown}{Enter}");
    expect(draft(m)).toBe("fix the login bug");
    expect(m.frame()).not.toContain("Prompt history");
  });

  it("Enter right after the typed words chooses what they found, not the list before them", async () => {
    const m = await start();
    await m.actions.run(PROMPT_SEARCH);
    await m.settle();
    await m.keys("lgn{Enter}");
    expect(draft(m)).toBe("fix the login bug");
  });

  it("takes into the field what reached the composer before the field had the focus", async () => {
    const m = await start();
    m.client.setDraft("s1", "half-written");
    await m.actions.run(PROMPT_SEARCH);
    // Keys typed in the same breath as the shortcut land in the composer first.
    m.client.setDraft("s1", "half-writtenlgn");
    await m.settle();
    expect(draft(m)).toBe("half-written");
    expect(m.frame()).toContain("fix the login bug");
    expect(m.frame()).not.toContain("add a dark mode toggle");
    await m.keys("{Enter}");
    expect(draft(m)).toBe("fix the login bug");
  });

  it("opens empty again after it was closed with a search typed", async () => {
    const m = await start();
    await m.actions.run(PROMPT_SEARCH);
    await m.settle();
    await m.keys("lgn{Escape}");
    await m.actions.run(PROMPT_SEARCH);
    await m.settle();
    expect(m.frame()).toContain("add a dark mode toggle");
  });

  it("asking again switches to every session, and the prompts of another session appear", async () => {
    const m = await start();
    seed(m.client, "s0", "Old work", [["migrate the database", "done"]]);
    await m.actions.run(PROMPT_SEARCH);
    await m.settle();
    expect(m.frame()).not.toContain("migrate the database");
    await m.actions.run(PROMPT_SEARCH);
    await m.settle();
    expect(m.frame()).toContain("migrate the database");
  });

  it("searches the saved sessions for the typed words and inserts the full saved prompt", async () => {
    const m = await start({
      settings: { promptHistory: { scope: "all" } },
      hits: [
        {
          sessionId: "old",
          submissionId: "sub1",
          sequence: "7",
          kind: "user",
          excerpt: "rewrite the parser…",
        },
        { sessionId: "old", submissionId: "sub2", sequence: "9", kind: "assistant", excerpt: "x" },
      ],
      full: "rewrite the parser to stream tokens",
    });
    await m.actions.run(PROMPT_SEARCH);
    await m.settle();
    await m.keys("parser");
    await eventually(() => expect(m.searches.at(-1)).toBe("parser"));
    await m.settle();
    expect(m.frame()).toContain("rewrite the parser");
    expect(m.frame()).toContain("saved");
    await m.keys("{Enter}");
    await eventually(() => expect(draft(m)).toBe("rewrite the parser to stream tokens"));
  });

  it("says the saved sessions could not be searched, not that nothing matched", async () => {
    const m = await start({
      settings: { promptHistory: { scope: "all" } },
      searchFailure: "index offline",
    });
    await m.actions.run(PROMPT_SEARCH);
    await m.settle();
    await m.keys("parser");
    await eventually(() => expect(m.searches.at(-1)).toBe("parser"));
    await eventually(() =>
      expect(m.frame()).toContain("Could not search saved sessions: index offline"),
    );
  });

  it("follows the settings: rows listed, preview and what choosing does", async () => {
    const m = await start({
      settings: { promptHistory: { maxResults: 1, previewRows: 0, insert: "append" } },
    });
    m.client.setDraft("s1", "please:");
    await m.actions.run(PROMPT_SEARCH);
    await m.settle();
    const frame = m.frame();
    expect(rows(frame, "add a dark mode toggle")).toBe(1);
    expect(frame).not.toContain("fix the login bug");
    expect(frame).not.toContain("Full prompt");
    await m.keys("{Enter}");
    expect(draft(m)).toBe("please: add a dark mode toggle");
  });

  it("starts in every session when the setting says so", async () => {
    const m = await start({ settings: { promptHistory: { scope: "all" } } });
    seed(m.client, "s0", "Old work", [["migrate the database", "done"]]);
    await m.actions.run(PROMPT_SEARCH);
    await m.settle();
    expect(m.frame()).toContain("migrate the database");
  });
});
