import { describe, expect, it } from "vitest";
import { matchesToolSchema } from "../../../packages/protocol/src/plugin-customization-contract.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { ADF_PAGE, PAGE, STORAGE } from "./fixtures.ts";
import { createHarness, SETTINGS, type Route } from "./harness.ts";

const tools = manifest.tools as unknown as { contributionId: string; outputSchema: never }[];
const fits = (tool: string, out: unknown) =>
  matchesToolSchema(tools.find((t) => t.contributionId === tool)?.outputSchema as never, out);
const link = (id: string) => `https://acme.atlassian.net/wiki/spaces/ENG/pages/${id}/Some+Title`;
const error = (status: number, body: unknown): Route => ({
  method: "GET",
  match: "/wiki/",
  reply: { status, body },
});

describe("confluence_search", () => {
  it("lists the latest pages when there are no words, with the ids the other tools take", async () => {
    const h = createHarness();
    const out = (await h.invoke("confluence_search", {})) as Record<string, unknown>;
    expect(h.sent[0]?.path).toContain("/wiki/rest/api/search?cql=");
    expect(decodeURIComponent(h.sent[0]?.path ?? "")).toContain(
      "type = page ORDER BY lastmodified DESC&limit=10",
    );
    expect(out).toMatchObject({
      type: "confluence.search",
      count: 3,
      truncated: false,
      columns: ["Title", "Space", "Edited", "Id", "Link"],
    });
    expect((out["rows"] as string[][])[0]).toEqual([
      "Release roadmap",
      "ENG",
      "2026-11-20",
      PAGE,
      `https://acme.atlassian.net/wiki/spaces/ENG/pages/${PAGE}/Release+roadmap`,
    ]);
    expect(fits("confluence_search", out)).toBe(true);
  });

  it("searches words as CQL text, escaping quotes, in one space when given", async () => {
    const h = createHarness();
    const out = (await h.invoke("confluence_search", {
      query: 'road "map"',
      space: "ENG",
      limit: 5,
    })) as Record<string, unknown>;
    expect(decodeURIComponent(h.sent[0]?.path ?? "")).toContain(
      'cql=type = page AND space = "ENG" AND text ~ "road \\"map\\""&limit=5',
    );
    expect(out["summary"]).toBe('0 results for “road "map"” in ENG');
  });

  it("uses the package's space when the call names none, and finds pages by their words", async () => {
    const h = createHarness({ settings: { ...SETTINGS, space: "DOCS" } });
    const out = (await h.invoke("confluence_search", { query: "meeting" })) as {
      rows: string[][];
    };
    expect(decodeURIComponent(h.sent[0]?.path ?? "")).toContain('space = "DOCS"');
    expect(out.rows.map((row) => row[0])).toEqual(["Meeting notes"]);
  });

  it("passes a CQL query through, and refuses words together with it", async () => {
    const h = createHarness();
    await h.invoke("confluence_search", { cql: 'label = "release"' });
    expect(decodeURIComponent(h.sent[0]?.path ?? "")).toContain('cql=label = "release"&limit=10');
    await expect(h.invoke("confluence_search", { cql: "type = page", query: "x" })).rejects.toThrow(
      /query or cql, not both/u,
    );
    await expect(h.invoke("confluence_search", { space: "a b" })).rejects.toThrow(/space key/u);
  });

  it("says there are more, and drops the half-read row of a cut response", async () => {
    const h = createHarness({
      routes: [
        {
          method: "GET",
          match: "/wiki/rest/api/search",
          reply: {
            status: 200,
            truncated: true,
            body: '{"results":[{"content":{"id":"1","type":"page","title":"One"}},{"content":{"id":"2","type":"page","tit',
          },
        },
      ],
    });
    const out = (await h.invoke("confluence_search", {})) as {
      rows: string[][];
      truncated: boolean;
    };
    expect(out.truncated).toBe(true);
    // The second row was cut mid-way: it is dropped, never guessed.
    expect(out.rows.map((row) => row[0])).toEqual(["One"]);
    const more = createHarness();
    const found = (await more.invoke("confluence_search", { limit: 2 })) as { notes: string[] };
    expect(found.notes[0]).toMatch(/More than 2 match/u);
  });

  it("explains an unauthenticated answer in terms of the basic scheme", async () => {
    const h = createHarness({
      routes: [error(401, { statusCode: 401, message: "Unauthorized" })].map((r) => ({
        ...r,
        match: "/wiki/rest",
      })),
    });
    await expect(h.invoke("confluence_search", {})).rejects.toThrow(
      /HTTP 401: Unauthorized: Confluence refused the request as unauthenticated.*basic/u,
    );
  });

  it("asks for the setup when nothing is connected, without a request", async () => {
    const h = createHarness({ settings: null });
    await expect(h.invoke("confluence_search", {})).rejects.toThrow(/Connect an HTTP API/u);
    expect(h.sent).toEqual([]);
  });
});

describe("confluence_read", () => {
  it("reads a page by id as Markdown with its space and version", async () => {
    const h = createHarness();
    const out = (await h.invoke("confluence_read", { id: PAGE })) as Record<string, unknown>;
    expect(h.sent.map((entry) => entry.path)).toEqual([
      `/wiki/api/v2/pages/${PAGE}?body-format=storage`,
      "/wiki/api/v2/spaces/100001",
    ]);
    expect(out).toMatchObject({
      type: "confluence.page",
      id: PAGE,
      title: "Release roadmap",
      url: `https://acme.atlassian.net/wiki/spaces/ENG/pages/${PAGE}/Release+roadmap`,
      summary: "Release roadmap in ENG (edited 2026-11-20)",
      truncated: false,
      meta: [
        { key: "Space", value: "Engineering (ENG)" },
        { key: "Version", value: "7" },
        { key: "Parent", value: "900" },
      ],
    });
    expect(String(out["text"])).toContain("## Goals\n\n- Ship search\n  - Spaces list");
    expect(String(out["text"])).toContain("[Unsupported Confluence macro: drawio]");
    expect(fits("confluence_read", out)).toBe(true);
  });

  it("takes a page link, with or without the title, and the old viewpage form", async () => {
    for (const ref of [
      link(PAGE),
      `https://acme.atlassian.net/wiki/spaces/ENG/pages/${PAGE}`,
      `https://acme.atlassian.net/wiki/pages/viewpage.action?pageId=${PAGE}`,
    ]) {
      const h = createHarness();
      await h.invoke("confluence_read", { id: ref });
      expect(h.sent[0]?.path).toContain(`/pages/${PAGE}?`);
    }
    await expect(createHarness().invoke("confluence_read", { id: "roadmap" })).rejects.toThrow(
      /not a Confluence page link or id/u,
    );
  });

  it("reads a page the API returns in Atlassian document format", async () => {
    const h = createHarness();
    const out = (await h.invoke("confluence_read", { id: ADF_PAGE })) as { text: string };
    expect(out.text).toContain("## Meeting notes");
    expect(out.text).toContain("- [x] Ship");
  });

  it("continues a long page from offset, saying where it stopped", async () => {
    const h = createHarness({ settings: { ...SETTINGS, readChars: 300 } });
    const first = (await h.invoke("confluence_read", { id: PAGE })) as Record<string, unknown>;
    expect(String(first["text"])).toHaveLength(300);
    expect(first["truncated"]).toBe(true);
    expect((first["notes"] as string[])[0]).toMatch(
      /^Showing characters 0–300 of \d+; call again with offset=300 for the rest\.$/u,
    );
    const next = (await h.invoke("confluence_read", { id: PAGE, offset: 300 })) as {
      text: string;
    };
    expect(next.text).not.toBe(first["text"]);
    expect(next.text.length).toBeGreaterThan(0);
  });

  it("keeps what arrived of a page the host cut, and says the end is missing", async () => {
    const whole = JSON.stringify({
      id: PAGE,
      title: "Cut page",
      spaceId: "100001",
      version: { number: 3 },
      body: { storage: { representation: "storage", value: "<p>First</p><p>Second line</p>" } },
    });
    const cut = whole.slice(0, whole.indexOf("Second") + 6);
    const h = createHarness({
      routes: [
        {
          method: "GET",
          match: `/wiki/api/v2/pages/${PAGE}`,
          reply: { status: 200, truncated: true, body: cut },
        },
      ],
    });
    const out = (await h.invoke("confluence_read", { id: PAGE })) as {
      text: string;
      truncated: boolean;
      notes: string[];
      title: string;
    };
    expect(out.title).toBe("Cut page");
    expect(out.text).toBe("First\n\nSecond");
    expect(out.truncated).toBe(true);
    expect(out.notes[0]).toMatch(/cut the page at its response size cap/u);
  });

  it("reports a missing page with the hint", async () => {
    const h = createHarness();
    await expect(h.invoke("confluence_read", { id: "999" })).rejects.toThrow(
      /HTTP 404: Not Found: No page with this id\.: Not found: the page or space does not exist/u,
    );
  });

  it("refuses a body the host withheld rather than guessing", async () => {
    const h = createHarness({
      routes: [
        {
          method: "GET",
          match: "/wiki/api/v2/pages",
          reply: { status: 200, body: "", withheld: "credentialed" },
        },
      ],
    });
    await expect(h.invoke("confluence_read", { id: PAGE })).rejects.toThrow(/withheld/u);
  });

  it("opens the page it read in the panel", async () => {
    const h = createHarness();
    await h.invoke("confluence_read", { id: PAGE });
    expect(h.panel()).toContain("Release roadmap");
    expect(h.panelIds()).toContain("append");
    expect(STORAGE.length).toBeGreaterThan(0);
  });
});
