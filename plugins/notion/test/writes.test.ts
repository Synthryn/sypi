import { describe, expect, it } from "vitest";
import { matchesToolSchema } from "../../../packages/protocol/src/plugin-customization-contract.ts";
import { Notion, NotionError } from "../src/api.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { DB, PAGE, PAGE_OBJECT } from "./fixtures.ts";
import { createHarness, failure, SETTINGS, type Route } from "./harness.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const tools = manifest.tools as unknown as { contributionId: string; outputSchema: never }[];
type H = ReturnType<typeof createHarness>;
const approval = (h: H) => eventually(() => expect(h.panelIds()).toContain("approve-w1"));
const propose = (h: H, id: string, input: unknown) => {
  const done = h.invoke(id, input) as Promise<Record<string, unknown>>;
  return { done, approved: approval(h) };
};

describe("notion_append", () => {
  const input = { id: PAGE, markdown: "## Notes\n\n- one\n- two\n\n```ts\nlet a = 1;\n```" };

  const long = `${"A paragraph.\n\n".repeat(200)}The last paragraph.`;

  it("shows a long text whole, to its last paragraph, before Post", async () => {
    const h = createHarness();
    const { done, approved } = propose(h, "notion_append", { id: PAGE, markdown: long });
    await approved;
    expect(h.panel()).toContain(long);
    expect(h.writes()).toEqual([]);
    await h.press("discard-w1");
    await done;
  });

  it("refuses text the card could not show whole, before anything is shown or sent", async () => {
    const h = createHarness();
    const markdown = `${"word ".repeat(1600)}end`;
    await expect(h.invoke("notion_append", { id: PAGE, markdown })).rejects.toThrow(
      /more than 8000 bytes of Markdown/u,
    );
    expect(h.panelIds()).not.toContain("approve-w1");
    expect(h.writes()).toEqual([]);
  });

  it("sends nothing until Post, shows what will be added, then PATCHes exactly that", async () => {
    const h = createHarness();
    const { done, approved } = propose(h, "notion_append", input);
    await approved;
    expect(h.writes()).toEqual([]);
    expect(h.panel()).toContain("Approve: Append to page");
    expect(h.panel()).toContain(`Roadmap (${PAGE})`);
    expect(h.panel()).toContain("4 blocks:");
    expect(h.panel()).toContain("- one");
    // The card keeps the Markdown's lines.
    const shown = h.panelNodes("text").find((node) => node.nodeId === "write-w1-preview");
    expect(shown?.text).toContain("## Notes\n\n- one\n- two");
    await h.press("approve-w1");
    const out = await done;
    expect(out).toMatchObject({ status: "posted", action: "Append to page" });
    expect(String(out["note"])).toBe("appended 4 blocks to “Roadmap”");
    expect(
      matchesToolSchema(
        tools.find((t) => t.contributionId === "notion_append")?.outputSchema as never,
        out,
      ),
    ).toBe(true);
    expect(h.writes()).toHaveLength(1);
    expect(h.writes()[0]).toMatchObject({
      method: "PATCH",
      destination: "notion-patch",
      path: `/v1/blocks/${PAGE}/children`,
      body: {
        children: [
          { type: "heading_2", heading_2: { rich_text: [{ text: { content: "Notes" } }] } },
          { type: "bulleted_list_item" },
          { type: "bulleted_list_item" },
          { type: "code", code: { language: "typescript" } },
        ],
      },
    });
    expect(h.writes()[0]?.headers["Notion-Version"]).toBe("2022-06-28");
    expect(h.panel()).toContain("Done: Append to page");
  });

  it("keeps the old page on screen and says so when it cannot be reloaded after a post", async () => {
    let broken = false;
    const h = createHarness({
      routes: [
        {
          method: "GET",
          match: `/v1/pages/${PAGE}`,
          reply: () =>
            broken
              ? failure(500, "internal_server_error", "reload failed")
              : { status: 200, body: PAGE_OBJECT },
        },
      ],
    });
    await h.command(PAGE);
    const { done, approved } = propose(h, "notion_append", input);
    await approved;
    broken = true;
    await h.press("approve-w1");
    const out = await done;
    expect(out).toMatchObject({ status: "posted" });
    expect(String(out["note"])).toContain("The panel still shows the old version");
    expect(String(out["note"])).toContain("reload failed");
  });

  it("sends nothing when discarded", async () => {
    const h = createHarness();
    const { done, approved } = propose(h, "notion_append", input);
    await approved;
    await h.press("discard-w1");
    expect(await done).toMatchObject({ status: "discarded" });
    expect(h.writes()).toEqual([]);
    expect(h.panel()).toContain("Discarded");
  });

  it("sends nothing when nobody answers in time", async () => {
    const h = createHarness();
    const out = await h.invoke("notion_append", input, 3050);
    expect(out).toMatchObject({ status: "expired" });
    expect(h.writes()).toEqual([]);
    expect(h.panelIds()).not.toContain("approve-w1");
    expect(h.panel()).toContain("Expired");
  });

  it("splits a long text over several requests, each within 16 KiB and 100 blocks", async () => {
    const h = createHarness();
    const markdown = Array.from({ length: 250 }, (_, at) => `Paragraph ${at}`).join("\n\n");
    const { done, approved } = propose(h, "notion_append", { id: PAGE, markdown });
    await approved;
    await h.press("approve-w1");
    expect(await done).toMatchObject({ status: "posted" });
    expect(h.writes().map((w) => (w.body["children"] as unknown[]).length)).toEqual([100, 100, 50]);
  });

  it("reports a part that failed after others were added, as not confirmed", async () => {
    let calls = 0;
    const routes: Route[] = [
      {
        method: "PATCH",
        match: /children/u,
        reply: () =>
          ++calls === 2
            ? failure(500, "internal_server_error", "boom")
            : { status: 200, body: { object: "list", results: [] } },
      },
    ];
    const h = createHarness({ routes });
    const markdown = Array.from({ length: 150 }, (_, at) => `P ${at}`).join("\n\n");
    const { done, approved } = propose(h, "notion_append", { id: PAGE, markdown });
    await approved;
    await h.press("approve-w1");
    const out = await done;
    expect(out).toMatchObject({ status: "failed" });
    expect(String(out["note"])).toMatch(/Not confirmed: 1 of 2 parts were added/u);
    expect(h.panel()).toContain("Not confirmed");
  });

  it("refuses before showing anything: a database, an empty text, no PATCH destination", async () => {
    const h = createHarness();
    await expect(h.invoke("notion_append", { id: DB, markdown: "x" })).rejects.toThrow(
      /goes to a page/u,
    );
    await expect(h.invoke("notion_append", { id: PAGE, markdown: "  " })).rejects.toThrow(
      /markdown is required/u,
    );
    const uncovered = createHarness({
      settings: { ...SETTINGS, destinations: SETTINGS.destinations.slice(0, 2) },
    });
    await expect(uncovered.invoke("notion_append", input)).rejects.toThrow(/No PATCH destination/u);
    expect(h.panelIds()).not.toContain("approve-w1");
    expect(uncovered.panelIds()).not.toContain("approve-w1");
  });

  it("refuses a proposal over 300 blocks", async () => {
    const markdown = Array.from({ length: 301 }, (_, at) => `P ${at}`).join("\n\n");
    await expect(createHarness().invoke("notion_append", { id: PAGE, markdown })).rejects.toThrow(
      /at most 300/u,
    );
  });
});

describe("notion_create", () => {
  it("creates a page under a page: title, parent and content in one POST", async () => {
    const h = createHarness();
    const { done, approved } = propose(h, "notion_create", {
      parent: PAGE,
      title: "Plan",
      markdown: "# Plan\n\n- [ ] start",
    });
    await approved;
    expect(h.panel()).toContain("Approve: Create page");
    expect(h.panel()).toContain("Title: Plan");
    expect(h.writes()).toEqual([]);
    await h.press("approve-w1");
    const out = await done;
    expect(out).toMatchObject({ status: "posted", action: "Create page" });
    expect(String(out["note"])).toContain("created “Plan” https://www.notion.so/");
    expect(h.writes()).toHaveLength(1);
    expect(h.writes()[0]).toMatchObject({
      method: "POST",
      destination: "notion-post",
      path: "/v1/pages",
      body: {
        parent: { page_id: PAGE },
        properties: { title: { title: [{ text: { content: "Plan" } }] } },
        children: [{ type: "heading_1" }, { type: "to_do", to_do: { checked: false } }],
      },
    });
  });

  it("creates a row in a database under the title property's own name", async () => {
    const h = createHarness();
    const { done, approved } = propose(h, "notion_create", {
      parent: DB,
      parentType: "database",
      title: "New task",
    });
    await approved;
    expect(h.panel()).toContain("Approve: Create database row");
    await h.press("approve-w1");
    expect(await done).toMatchObject({ status: "posted" });
    expect(h.writes()[0]?.body).toEqual({
      parent: { database_id: DB },
      properties: { Name: { title: [{ type: "text", text: { content: "New task" } }] } },
    });
  });

  it("finds out whether the parent is a database when no type is given", async () => {
    const h = createHarness();
    const { done, approved } = propose(h, "notion_create", { parent: DB, title: "T" });
    await approved;
    await h.press("approve-w1");
    await done;
    expect(h.writes()[0]?.body["parent"]).toEqual({ database_id: DB });
  });

  it("uses the parent setting when the call names none, and asks for one when there is none", async () => {
    const h = createHarness({
      settings: {
        ...SETTINGS,
        parent: `https://www.notion.so/Roadmap-${PAGE.replaceAll("-", "")}`,
      },
    });
    const { done, approved } = propose(h, "notion_create", { title: "Via setting" });
    await approved;
    await h.press("approve-w1");
    await done;
    expect(h.writes()[0]?.body["parent"]).toEqual({ page_id: PAGE });
    await expect(createHarness().invoke("notion_create", { title: "x" })).rejects.toThrow(
      /Name the parent/u,
    );
    await expect(
      createHarness().invoke("notion_create", { parent: PAGE, title: " " }),
    ).rejects.toThrow(/title is required/u);
  });

  it("puts the first 100 blocks in the page and appends the rest to it", async () => {
    const h = createHarness();
    const markdown = Array.from({ length: 130 }, (_, at) => `P ${at}`).join("\n\n");
    const { done, approved } = propose(h, "notion_create", {
      parent: PAGE,
      title: "Long",
      markdown,
    });
    await approved;
    await h.press("approve-w1");
    expect(await done).toMatchObject({ status: "posted" });
    expect(h.writes().map((w) => `${w.method} ${w.path}`)).toEqual([
      "POST /v1/pages",
      "PATCH /v1/blocks/a1b2c3d4-0000-4000-8000-0000000000f1/children",
    ]);
    expect(h.writes().map((w) => (w.body["children"] as unknown[]).length)).toEqual([100, 30]);
  });

  it("refuses up front when a part of the plan has no destination", async () => {
    const noPost = createHarness({
      settings: { ...SETTINGS, destinations: [SETTINGS.destinations[0], SETTINGS.destinations[2]] },
    });
    await expect(noPost.invoke("notion_create", { parent: PAGE, title: "x" })).rejects.toThrow(
      /No POST destination/u,
    );
  });
});

const transport = (status: number, body = "") =>
  new Notion(async () => ({ status, body, truncated: false }));

describe("the client", () => {
  it("marks a write that failed on the server as possibly applied, and a refused one as not", async () => {
    const error = await transport(502, "{}")
      .append(PAGE, [])
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NotionError);
    expect((error as NotionError).effects).toBe("unknown");
    const refused = await transport(
      400,
      JSON.stringify({ object: "error", code: "validation_error", message: "bad" }),
    )
      .append(PAGE, [])
      .catch((caught: unknown) => caught);
    expect((refused as NotionError).effects).toBe("none");
    expect((refused as NotionError).code).toBe("validation_error");
  });

  it("treats a 2xx write as done even when its answer was withheld or cut", async () => {
    const withheld = new Notion(async () => ({
      status: 200,
      body: "",
      truncated: false,
      withheld: "credentialed",
    }));
    await expect(withheld.append(PAGE, [])).resolves.toEqual({});
    const cut = new Notion(async () => ({
      status: 200,
      body: '{"object":"list","res',
      truncated: true,
    }));
    await expect(cut.append(PAGE, [])).resolves.toBeDefined();
  });
});

describe("a card the host did not show", () => {
  it("fails the call and is gone: the next change still works and Post cannot send the failed one", async () => {
    const h = createHarness();
    h.refuseNextPanel();
    const failed = await h
      .invoke("notion_append", { id: PAGE, markdown: "Never seen" })
      .then(() => "", String);
    const next = h.invoke("notion_append", { id: PAGE, markdown: "Seen" });
    await eventually(() => expect(h.panels).not.toEqual([]));
    expect(h.panel()).not.toContain("Never seen");
    await h.press("approve-w1");
    expect(h.writes()).toEqual([]);
    await h.press("approve-w2");
    expect(await next).toMatchObject({ status: "posted" });
    expect(h.writes()).toHaveLength(1);
    expect(failed).toContain("Nothing was sent: the change is too long to show, split it.");
  });

  it("does not stay when the person drafted it, and the draft does", async () => {
    const h = createHarness();
    await h.command(PAGE);
    await h.press("append");
    await h.type("c-body", "My draft");
    h.refuseNextPanel();
    const failed = await h.press("stage").then(() => "", String);
    await h.press("approve-w1");
    expect(h.writes()).toEqual([]);
    expect(h.panelIds()).not.toContain("approve-w1");
    expect(h.panelNodes("input").find((node) => node.nodeId === "c-body")?.value).toBe("My draft");
    expect(failed).toContain("Nothing was sent: the change is too long to show, split it.");
    await h.press("stage");
    await h.press("approve-w2");
    expect(h.writes()).toHaveLength(1);
  });
});
