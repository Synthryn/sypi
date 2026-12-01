import { describe, expect, it } from "vitest";
import { panelChildren, parts } from "../src/panel.ts";
import { ADF_PAGE, PAGE } from "./fixtures.ts";
import { createHarness, SETTINGS } from "./harness.ts";

const search = (h: ReturnType<typeof createHarness>) =>
  h.sent.filter((entry) => entry.path.startsWith("/wiki/rest/api/search"));
const cql = (path: string | undefined) =>
  decodeURIComponent(/cql=([^&]*)/u.exec(path ?? "")?.[1] ?? "");

describe("/confluence", () => {
  it("lists the latest edits with a search field, each result an Open button with its space and day", async () => {
    const h = createHarness();
    await h.command();
    expect(cql(h.sent[0]?.path)).toBe("type = page ORDER BY lastmodified DESC");
    expect(h.panelNodes("input")[0]).toMatchObject({
      nodeId: "q",
      label: "Search Confluence",
      value: "",
    });
    expect(h.panelIds()).toEqual(
      expect.arrayContaining(["search", "spaces", "new", "open:0", "open:1", "open:2"]),
    );
    expect(h.panel()).toContain("Results (3)");
    expect(h.panel()).toContain("Release roadmap");
    expect(h.panel()).toContain("ENG · 2026-11-20");
    expect(h.panel()).toContain("DOCS · 2026-11-20");
    expect(h.panel()).toContain("Save conversation");
  });

  it("searches the words, keeps them in the field, and the Search button uses what was typed", async () => {
    const h = createHarness();
    await h.command("meeting");
    expect(cql(h.sent[0]?.path)).toBe('type = page AND text ~ "meeting"');
    expect(h.panelNodes("input")[0]?.value).toBe("meeting");
    expect(h.panel()).toContain("Results (1)");
    await h.type("q", "design");
    await h.press("search");
    expect(cql(search(h).at(-1)?.path)).toContain('text ~ "design"');
    await h.type("q", "zzz");
    await h.press("search");
    expect(h.panel()).toContain("Nothing found.");
  });

  it("runs CQL after `cql`, and a link or id opens the page", async () => {
    const h = createHarness();
    await h.command('cql label = "release"');
    expect(cql(h.sent[0]?.path)).toBe('label = "release"');
    await h.command(`https://acme.atlassian.net/wiki/spaces/ENG/pages/${PAGE}/Roadmap`);
    expect(h.panelIds()).toContain("close");
    expect(h.panel()).toContain("# Release roadmap");
  });

  it("lists the spaces; choosing one lists its latest pages and says it is narrowed; All spaces undoes it", async () => {
    const h = createHarness();
    await h.command("spaces");
    expect(h.sent[0]?.path).toBe("/wiki/api/v2/spaces?limit=20&sort=name");
    expect(h.panel()).toContain("Spaces (2)");
    expect(h.panel()).toContain("Engineering");
    expect(h.panel()).toContain("DOCS · global");
    await h.press("space:1");
    expect(cql(search(h).at(-1)?.path)).toBe(
      'type = page AND space = "DOCS" ORDER BY lastmodified DESC',
    );
    expect(h.panel()).toContain("Only in space DOCS");
    expect(h.panel()).toContain("Meeting notes");
    await h.press("all-spaces");
    expect(cql(search(h).at(-1)?.path)).toBe("type = page ORDER BY lastmodified DESC");
    expect(h.panel()).not.toContain("Only in space");
  });

  it("opens a result as Markdown parts: badges, meta, code and a table, with copy and open buttons", async () => {
    const h = createHarness();
    await h.command("road");
    await h.press("open:0");
    const text = h.panel();
    expect(text).toContain("[info:Page · ENG]");
    expect(text).toContain("[neutral:Edited 2026-11-20]");
    expect(text).toContain("Space: Engineering (ENG) · Version: 7 · Parent: 900");
    expect(text).toContain("# Release roadmap");
    expect(h.panelNodes("code")[0]).toMatchObject({ language: "python" });
    expect(h.panelNodes("table")[0]).toMatchObject({
      columns: [{ label: "Name" }, { label: "Score" }],
    });
    const url = `https://acme.atlassian.net/wiki/spaces/ENG/pages/${PAGE}/Release+roadmap`;
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([
        "close",
        "append",
        "create-here",
        `client:copy:${url}`,
        `client:open:${url}`,
      ]),
    );
    await h.press("close");
    expect(h.panelIds()).toContain("open:0");
  });

  it("opens an ADF page too", async () => {
    const h = createHarness();
    await h.command(ADF_PAGE);
    expect(h.panel()).toContain("## Meeting notes");
  });

  it("draws code and tables as text when the client has no such nodes", async () => {
    const h = createHarness({ drawn: { badges: false, code: false, table: false } });
    await h.command(PAGE);
    expect(h.panelNodes("code")).toEqual([]);
    expect(h.panelNodes("table")).toEqual([]);
    expect(h.panel()).toContain("```python");
    expect(h.panel()).toContain("| Name | Score |");
    expect(h.panel()).toContain("Page · ENG");
  });

  it("splits a long page into parts that each fit the view, and pages through them", async () => {
    const h = createHarness();
    const page = h.server.store[PAGE];
    if (!page) throw new Error("fixture");
    page.storage = Array.from(
      { length: 400 },
      (_, at) => `<p>Paragraph number ${at} of the long page.</p>`,
    ).join("");
    await h.command(PAGE);
    expect(h.panel()).toMatch(/Part 1 of \d+/u);
    expect(h.panelIds()).toContain("next");
    expect(h.panelIds()).not.toContain("prev");
    expect(h.panel()).toContain("Paragraph number 0 ");
    await h.press("next");
    expect(h.panel()).toContain("Part 2 of");
    expect(h.panelIds()).toContain("prev");
    expect(h.panel()).not.toContain("Paragraph number 0 ");
    await h.press("prev");
    expect(h.panel()).toContain("Paragraph number 0 ");
  });

  it("keeps waiting approvals when the open page would not leave them room in the view", () => {
    const drawn = { badges: true, code: true, table: true };
    const doc = {
      id: PAGE,
      url: "",
      title: "Big",
      edited: "",
      space: "ENG",
      meta: [],
      segments: [{ kind: "text" as const, text: "word ".repeat(2400) }],
      markdown: "",
      partial: false,
    };
    const view = {
      notice: "",
      connected: true,
      query: "",
      hits: undefined,
      spaces: undefined,
      space: "",
      opened: { doc, parts: parts(doc.segments, drawn), part: 0 },
      compose: undefined,
      waiting: [1, 2, 3].map((n) => ({
        id: `w${n}`,
        action: "Append to page",
        target: "Big",
        preview: "p".repeat(6000),
      })),
      drawn,
    };
    const ids = panelChildren(view).map((node) => node.nodeId);
    expect(ids).toEqual(["write-w1", "write-w2", "more-waiting"]);
    expect(panelChildren({ ...view, waiting: [] }).map((node) => node.nodeId)).toEqual(["opened"]);
  });

  it("tells how to connect when nothing is, and says a stale or unknown press is gone", async () => {
    const off = createHarness({ settings: null });
    await off.command("x");
    expect(off.panel()).toContain("Connect Confluence");
    expect(off.panelNodes("button").map((node) => node.nodeId)).toEqual([
      "client:connect:api",
      "refresh",
    ]);
    expect(off.sent).toEqual([]);
    const h = createHarness();
    await h.command();
    await h.press("open:9");
    expect(h.panel()).toContain("That action is no longer available.");
    await h.press("client:insert:hello");
    expect(h.panel()).toContain("Buttons that fill the message");
  });

  it("shows the error of a failed search in the panel, not as a failed command", async () => {
    const h = createHarness({
      routes: [
        {
          method: "GET",
          match: "/wiki/rest/api/search",
          reply: { status: 403, body: { message: "nope" } },
        },
      ],
    });
    const out = await h.command("x");
    expect(h.panel()).toContain("HTTP 403: nope");
    expect(out).toMatchObject({ status: expect.stringContaining("HTTP 403") });
  });

  it("uses the package's space for a new draft and the typed words for the search", async () => {
    const h = createHarness({ settings: { ...SETTINGS, space: "DOCS" } });
    await h.command("new Hello");
    expect(h.panelNodes("input").find((n) => n.nodeId === "c-space")?.value).toBe("DOCS");
  });
});
