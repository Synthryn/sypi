import { describe, expect, it } from "vitest";
import { matchesToolSchema } from "../../../packages/protocol/src/plugin-customization-contract.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { CHILD, DOCS, ENG, NEW_ID, PAGE, STORAGE, failure } from "./fixtures.ts";
import { createHarness, SETTINGS, type Route } from "./harness.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const tools = manifest.tools as unknown as { contributionId: string; outputSchema: never }[];
type H = ReturnType<typeof createHarness>;
const approval = (h: H) => eventually(() => expect(h.panelIds()).toContain("approve-w1"));
const settled = (h: H, input: unknown, remainingMs?: number) => {
  const done = h.invoke("confluence_write", input, remainingMs) as Promise<Record<string, unknown>>;
  return { done, approved: approval(h) };
};
const preview = (h: H) => h.panelNodes("text").find((node) => node.nodeId === "write-w1-preview");
const sentBody = (h: H) =>
  (h.writes()[0]?.body["body"] as { value?: string } | undefined)?.value ?? "";
const route = (method: string, match: string | RegExp, status: number, body: unknown): Route => ({
  method,
  match,
  reply: { status, body },
});

describe("confluence_write append", () => {
  const input = { mode: "append", id: PAGE, markdown: "## Notes\n\n- one\n- two\n\nSee **this**." };

  it("sends nothing until Post, shows the exact Markdown and the space, then PUTs the page with the text added", async () => {
    const h = createHarness();
    const { done, approved } = settled(h, input);
    await approved;
    expect(h.writes()).toEqual([]);
    expect(h.panel()).toContain("Approve: Append to page");
    expect(h.panel()).toContain(`Release roadmap (${PAGE})`);
    expect(preview(h)?.text).toBe(
      `Space: Engineering (ENG)\nPage: Release roadmap\nAdded at the end of the page:\n\n${input.markdown}`,
    );
    await h.press("approve-w1");
    const out = await done;
    expect(out).toMatchObject({ status: "posted", action: "Append to page" });
    expect(out["note"]).toBe("appended to “Release roadmap” (version 8)");
    expect(
      matchesToolSchema(
        tools.find((t) => t.contributionId === "confluence_write")?.outputSchema as never,
        out,
      ),
    ).toBe(true);
    expect(h.writes()).toHaveLength(1);
    expect(h.writes()[0]).toMatchObject({
      method: "PUT",
      destination: "confluence-put",
      path: `/wiki/api/v2/pages/${PAGE}`,
      body: {
        id: PAGE,
        status: "current",
        title: "Release roadmap",
        version: { number: 8 },
        body: { representation: "storage" },
      },
    });
    const sent = sentBody(h);
    expect(sent.startsWith(STORAGE)).toBe(true);
    expect(sent.slice(STORAGE.length)).toBe(
      "<h2>Notes</h2><ul><li>one</li><li>two</li></ul><p>See <strong>this</strong>.</p>",
    );
    expect(h.server.store[PAGE]?.version).toBe(8);
    expect(h.panel()).toContain("Done: Append to page");
  });

  it("sends nothing when discarded", async () => {
    const h = createHarness();
    const { done, approved } = settled(h, input);
    await approved;
    await h.press("discard-w1");
    expect(await done).toMatchObject({ status: "discarded" });
    expect(h.writes()).toEqual([]);
    expect(h.panel()).toContain("Discarded");
  });

  it("sends nothing when nobody answers in time", async () => {
    const h = createHarness();
    expect(await h.invoke("confluence_write", input, 3050)).toMatchObject({ status: "expired" });
    expect(h.writes()).toEqual([]);
    expect(h.panelIds()).not.toContain("approve-w1");
    expect(h.panel()).toContain("Expired");
  });

  it("extends the page as it is at Post, not as it was when previewed", async () => {
    const h = createHarness();
    const { done, approved } = settled(h, input);
    await approved;
    const page = h.server.store[PAGE];
    if (!page) throw new Error("fixture");
    page.storage = `${page.storage}<p>Edited meanwhile</p>`;
    page.version = 9;
    await h.press("approve-w1");
    expect(await done).toMatchObject({ status: "posted" });
    expect(h.writes()[0]?.body).toMatchObject({ version: { number: 10 } });
    expect(sentBody(h)).toContain("Edited meanwhile");
  });

  it("reports a version conflict as not confirmed, with Confluence's reason", async () => {
    const h = createHarness({
      routes: [
        route("PUT", "/wiki/api/v2/pages", 409, failure(409, "Conflict", "Version 8 is stale.")[1]),
      ],
    });
    const { done, approved } = settled(h, input);
    await approved;
    await h.press("approve-w1");
    const out = await done;
    expect(out).toMatchObject({ status: "failed" });
    expect(String(out["note"])).toMatch(/Not confirmed: HTTP 409: Conflict: Version 8 is stale\./u);
    expect(h.panel()).toContain("Not confirmed");
  });

  it("calls a failed delivery of a write unknown, not failed for sure", async () => {
    const h = createHarness({ routes: [route("PUT", "/wiki/api/v2/pages", 502, "bad gateway")] });
    const { done, approved } = settled(h, input);
    await approved;
    await h.press("approve-w1");
    expect(await done).toMatchObject({
      status: "failed",
      note: expect.stringContaining("Not confirmed: HTTP 502"),
    });
  });

  it("refuses, before any card, a page the host could only cut: it would lose the end", async () => {
    const whole = JSON.stringify({
      id: PAGE,
      title: "Big",
      spaceId: ENG,
      version: { number: 2 },
      body: { storage: { value: `<p>${"x".repeat(300)}</p>` } },
    });
    const h = createHarness({
      routes: [
        {
          method: "GET",
          match: `/wiki/api/v2/pages/${PAGE}`,
          reply: { status: 200, truncated: true, body: whole.slice(0, 200) },
        },
      ],
    });
    await expect(h.invoke("confluence_write", input)).rejects.toThrow(/too large to read in full/u);
    expect(h.panelIds()).not.toContain("approve-w1");
    expect(h.writes()).toEqual([]);
  });

  it("refuses text that would take the page past one request", async () => {
    const page = createHarness();
    const stored = page.server.store[PAGE];
    if (stored) stored.storage = `<p>${"y".repeat(14990)}</p>`;
    await expect(page.invoke("confluence_write", input)).rejects.toThrow(
      /more than one API request holds/u,
    );
    expect(page.writes()).toEqual([]);
  });

  it("refuses Markdown over what one card shows whole, and a missing id or text", async () => {
    const h = createHarness();
    await expect(
      h.invoke("confluence_write", { ...input, markdown: "a".repeat(6001) }),
    ).rejects.toThrow(/more than 6000 bytes/u);
    await expect(h.invoke("confluence_write", { ...input, markdown: "  " })).rejects.toThrow(
      /markdown is required/u,
    );
    await expect(h.invoke("confluence_write", { ...input, id: "roadmap" })).rejects.toThrow(
      /not a Confluence page link or id/u,
    );
    await expect(h.invoke("confluence_write", { mode: "delete" })).rejects.toThrow(
      /mode is append or create/u,
    );
  });

  it("is refused up front when no PUT destination is consented", async () => {
    const h = createHarness({
      settings: {
        ...SETTINGS,
        destinations: SETTINGS.destinations.filter((d) => d.method !== "PUT"),
      },
    });
    await expect(h.invoke("confluence_write", input)).rejects.toThrow(/No PUT destination covers/u);
    expect(h.panelIds()).not.toContain("approve-w1");
  });
});

describe("confluence_write create", () => {
  const input = {
    mode: "create",
    space: "ENG",
    title: "Launch plan",
    markdown: "# Launch plan\n\n1. Ship\n2. Tell people",
  };

  it("shows the exact Markdown with the space and parent, then POSTs the page", async () => {
    const h = createHarness();
    const { done, approved } = settled(h, { ...input, parent: PAGE });
    await approved;
    expect(h.writes()).toEqual([]);
    expect(h.panel()).toContain("Approve: Create child page");
    expect(h.panel()).toContain("Engineering (ENG) › Release roadmap");
    expect(preview(h)?.text).toBe(
      `Space: Engineering (ENG)\nParent: Release roadmap (${PAGE})\nTitle: Launch plan\n\n${input.markdown}`,
    );
    await h.press("approve-w1");
    const out = await done;
    expect(out).toMatchObject({ status: "posted", action: "Create child page" });
    expect(out["note"]).toBe(
      `created “Launch plan” https://acme.atlassian.net/wiki/spaces/ENG/pages/${NEW_ID}/New`,
    );
    expect(h.writes()[0]).toMatchObject({
      method: "POST",
      destination: "confluence-post",
      path: "/wiki/api/v2/pages",
      body: { spaceId: ENG, parentId: PAGE, status: "current", title: "Launch plan" },
    });
    expect(sentBody(h)).toBe("<h1>Launch plan</h1><ol><li>Ship</li><li>Tell people</li></ol>");
    expect(h.server.created).toHaveLength(1);
  });

  it("creates at the top of the space without a parent, and in the package's space by default", async () => {
    const h = createHarness({ settings: { ...SETTINGS, space: "DOCS" } });
    const { done, approved } = settled(h, { mode: "create", title: "Plain" });
    await approved;
    expect(h.panel()).toContain("Approve: Create page");
    expect(preview(h)?.text).toContain("Parent: none (the space's top level)");
    await h.press("approve-w1");
    expect(await done).toMatchObject({ status: "posted" });
    expect(h.writes()[0]?.body).toMatchObject({ spaceId: DOCS, body: { value: "" } });
    expect(h.writes()[0]?.body).not.toHaveProperty("parentId");
  });

  it("takes the parent's space when only a parent is named", async () => {
    const h = createHarness();
    const { done, approved } = settled(h, { mode: "create", title: "Child", parent: CHILD });
    await approved;
    await h.press("approve-w1");
    await done;
    expect(h.writes()[0]?.body).toMatchObject({ spaceId: ENG, parentId: CHILD });
  });

  it("refuses what it cannot place: no space, an unknown space, a parent elsewhere, no title", async () => {
    const h = createHarness();
    await expect(h.invoke("confluence_write", { mode: "create", title: "x" })).rejects.toThrow(
      /Name the space/u,
    );
    await expect(
      h.invoke("confluence_write", { mode: "create", title: "x", space: "NOPE" }),
    ).rejects.toThrow(/No space “NOPE”/u);
    await expect(
      h.invoke("confluence_write", { mode: "create", title: "x", space: "DOCS", parent: PAGE }),
    ).rejects.toThrow(/parent page is not in space DOCS/u);
    await expect(
      h.invoke("confluence_write", { mode: "create", title: "x", space: "a b" }),
    ).rejects.toThrow(/not a space key/u);
    await expect(
      h.invoke("confluence_write", { mode: "create", space: "ENG", title: " " }),
    ).rejects.toThrow(/title is required/u);
    expect(h.writes()).toEqual([]);
  });

  it("is refused up front when no POST destination is consented", async () => {
    const h = createHarness({
      settings: {
        ...SETTINGS,
        destinations: SETTINGS.destinations.filter((d) => d.method !== "POST"),
      },
    });
    await expect(h.invoke("confluence_write", input)).rejects.toThrow(
      /No POST destination covers/u,
    );
  });
});

describe("a draft written in the panel", () => {
  it("appends: Append, type the Markdown, Preview, Post — the same card, without a tool call waiting", async () => {
    const h = createHarness();
    await h.command(PAGE);
    await h.press("append");
    expect(h.panel()).toContain("Append to Release roadmap");
    await h.type("c-body", "A new line");
    await h.press("stage");
    expect(h.panel()).toContain("Approve: Append to page");
    expect(h.writes()).toEqual([]);
    await h.press("approve-w1");
    expect(h.writes()[0]).toMatchObject({ method: "PUT", path: `/wiki/api/v2/pages/${PAGE}` });
    expect(h.panel()).toContain("Done: Append to page");
    // The open page is read again and the draft is gone.
    expect(h.panelIds()).not.toContain("c-body");
    expect(h.panel()).toContain("Release roadmap");
  });

  it("takes the form away while its preview waits, so the card is not pushed off a scrolled dock, and gives it back on Discard", async () => {
    const h = createHarness();
    await h.command(PAGE);
    await h.press("append");
    await h.type("c-body", "Keep me");
    await h.press("stage");
    expect(h.panelIds()).toContain("approve-w1");
    expect(h.panelIds()).not.toContain("c-body");
    expect(h.panelIds()).not.toContain("stage");
    expect(h.panel()).toContain("Your draft is kept");
    await h.press("discard-w1");
    expect(h.panelNodes("input").find((n) => n.nodeId === "c-body")?.value).toBe("Keep me");
  });

  it("creates a child page from New subpage with the page's space already filled in", async () => {
    const h = createHarness();
    await h.command(PAGE);
    await h.press("create-here");
    expect(h.panelNodes("input").find((n) => n.nodeId === "c-space")?.value).toBe("ENG");
    await h.type("c-title", "Sub");
    await h.type("c-body", "Words");
    await h.press("stage");
    await h.press("approve-w1");
    expect(h.writes()[0]?.body).toMatchObject({ spaceId: ENG, parentId: PAGE, title: "Sub" });
  });

  it("takes pasted text into the draft, and refuses more than one card shows whole", async () => {
    const h = createHarness();
    await h.command("new Idea");
    expect(h.panelNodes("input").find((n) => n.nodeId === "c-title")?.value).toBe("Idea");
    await h.command("first part");
    await h.command("second part");
    expect(h.panelNodes("input").find((n) => n.nodeId === "c-body")?.value).toBe(
      "first part\n\nsecond part",
    );
    await h.command("z".repeat(6000));
    expect(h.panel()).toContain("more than 6000 bytes");
    await h.command("cancel");
    expect(h.panelIds()).not.toContain("c-body");
  });

  it("says what is missing instead of previewing a page with no space", async () => {
    const h = createHarness();
    await h.command("new Idea");
    await h.type("c-body", "Words");
    await h.press("stage");
    expect(h.panel()).toContain("Name the space");
    expect(h.panelIds()).not.toContain("approve-w1");
  });
});

describe("a card the host did not show", () => {
  it("fails the call and is gone: the next change still works and Post cannot send the failed one", async () => {
    const h = createHarness();
    h.refuseNextPanel();
    const failed = await h
      .invoke("confluence_write", { mode: "append", id: PAGE, markdown: "Never seen" })
      .then(() => "", String);
    const next = h.invoke("confluence_write", { mode: "append", id: PAGE, markdown: "Seen" });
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
