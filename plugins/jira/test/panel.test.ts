import { afterEach, describe, expect, it } from "vitest";
import { SITE_CLOUD } from "./fixtures.ts";
import { createHarness, SETTINGS, type Flavor, type Route } from "./harness.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (
  settings: Record<string, unknown> = {},
  routes: Route[] = [],
  flavor: Flavor = "cloud",
) => {
  harness = createHarness({ flavor, routes, settings: { ...SETTINGS, ...settings } });
  return harness;
};
type H = ReturnType<typeof createHarness>;
const buttons = (h: H) => h.panelNodes("button").map((node) => node.nodeId);
const badges = (h: H) => h.panelNodes("badges").flatMap((node) => node.items ?? []);
const searches = (h: H) => h.sent.filter((entry) => entry.url.includes("/search"));
const jqlOf = (entry: H["sent"][number] | undefined) =>
  new URL(entry?.url ?? "https://x").searchParams.get("jql");

describe("/jira before Jira is connected", () => {
  it("draws the steps to connect and a button that checks again, for the command and the press", async () => {
    harness = createHarness({ settings: null });
    const h = harness;
    await h.command();
    expect(h.panel()).toContain("Jira is not connected.");
    expect(h.panel()).toContain("Connect an HTTP API");
    expect(buttons(h)).toEqual([
      "client:connect:api https://your-site.atlassian.net jira",
      "refresh",
    ]);
    expect(h.sent).toEqual([]);
    await expect(h.press("refresh")).resolves.toEqual({ status: "Jira is not connected." });
    expect(h.panels).toHaveLength(2);
  });
});

describe("/jira", () => {
  it("groups my open issues by status, in progress first, each with Open and Link", async () => {
    const h = start();
    await h.command();
    expect(jqlOf(h.sent[0])).toBe(
      "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC",
    );
    expect(new URL(h.sent[0]?.url ?? "").searchParams.get("maxResults")).toBe("50");
    const panel = h.panel();
    expect(panel.indexOf("In Progress (2)")).toBeGreaterThan(-1);
    expect(panel.indexOf("In Progress (2)")).toBeLessThan(panel.indexOf("To Do (1)"));
    expect(panel).toContain("My open issues");
    expect(panel).toContain("ENG-1 Fix the header · High");
    expect(panel).toContain("ENG-5 Ship the footer · Highest");
    expect(panel).toContain("ENG-2 Add dark mode");
    expect(panel).not.toContain("Update the docs");
    expect(buttons(h)).toEqual(
      expect.arrayContaining([
        "open:ENG-1",
        "link:ENG-1",
        "open:ENG-2",
        "link:ENG-2",
        "refresh",
        "query:0",
      ]),
    );
  });

  it("searches by JQL, by words and by preset, and shows what it ran", async () => {
    const h = start({ jqlPresets: { Everything: "project = ENG ORDER BY key" } });
    await h.command("jql project = ENG AND type = Bug");
    expect(jqlOf(h.sent[0])).toBe("project = ENG AND type = Bug");
    expect(h.panel()).toContain("project = ENG AND type = Bug");
    expect(h.panel()).toContain("Update the docs");
    await h.command("search header");
    expect(jqlOf(h.sent[1])).toBe('text ~ "header" ORDER BY updated DESC');
    expect(h.panel()).toContain("“header”");
    await h.command("preset everything");
    expect(jqlOf(h.sent[2])).toBe("project = ENG ORDER BY key");
    expect(h.panel()).toContain("Everything");
    await h.command("preset nope");
    expect(h.panel()).toContain("No preset “nope”");
  });

  it("offers the presets as query buttons, and refresh repeats the last query", async () => {
    const h = start({ jqlPresets: { Everything: "project = ENG ORDER BY key" } });
    await h.command();
    expect(buttons(h)).toEqual(expect.arrayContaining(["query:0", "query:1"]));
    expect(h.panelNodes("button").map((n) => n.label)).toEqual(
      expect.arrayContaining(["My open issues", "Everything"]),
    );
    await h.press("query:1");
    expect(jqlOf(searches(h).at(-1))).toBe("project = ENG ORDER BY key");
    await h.press("refresh");
    expect(searches(h)).toHaveLength(3);
    expect(jqlOf(searches(h).at(-1))).toBe("project = ENG ORDER BY key");
    await h.press("query:0");
    expect(jqlOf(searches(h).at(-1))).toContain("currentUser()");
    await h.press("query:7");
    expect(h.panel()).toContain("That query is gone.");
  });

  it("follows the settings: fetch size and issues per status", async () => {
    const h = start({ panelFetch: 25 });
    await h.command();
    expect(new URL(h.sent[0]?.url ?? "").searchParams.get("maxResults")).toBe("25");
    harness?.cleanup();
    const few = start({ panelItems: 1 });
    await few.command();
    expect(few.panel()).toContain("In Progress (2)");
    expect(few.panel()).not.toContain("ENG-5");
    expect(few.panel()).toContain("… 1 more not shown");
  });

  it("says so when nothing matches", async () => {
    const h = start({}, [
      { match: "GET /search/jql", reply: { status: 200, body: { issues: [], isLast: true } } },
    ]);
    await h.command("refresh");
    expect(h.panel()).toContain("No issues for My open issues.");
  });

  it("opens an issue: a status chip toned by its category, facts, comments and the moves as buttons", async () => {
    const h = start();
    await h.command("eng-1");
    expect(badges(h)).toEqual([
      { label: "In Progress", tone: "warning" },
      { label: "High", tone: "neutral" },
    ]);
    const panel = h.panel();
    expect(panel).toContain("ENG-1 Fix the header");
    expect(panel).toContain("Jarod K · Task · bug · due 2026-12-01");
    expect(panel).toContain("Ana L: Reproduced on `Safari`");
    expect(
      h
        .panelNodes("button")
        .filter((n) => n.nodeId.startsWith("move:ENG-1:"))
        .map((n) => n.label),
    ).toEqual(["Move to Start progress", "Move to Done", "Move to Send to review"]);
  });

  it("says when the moves could not be loaded instead of offering none silently", async () => {
    const h = start({}, [
      {
        match: /^GET \/issue\/[A-Z]+-\d+\/transitions$/u,
        reply: { status: 500, body: { errorMessages: ["boom"] } },
      },
    ]);
    await h.command("eng-1");
    expect(h.panel()).toContain("moves unavailable");
    expect(h.panelNodes("button").some((n) => n.nodeId.startsWith("move:"))).toBe(false);
  });

  it("colours the chip by the settings: another tone for a category, or none at all", async () => {
    const custom = start({ stateTones: { indeterminate: "danger" } });
    await custom.command("ENG-1");
    expect(badges(custom)[0]).toEqual({ label: "In Progress", tone: "danger" });
    harness?.cleanup();
    const plain = start({ tones: false });
    await plain.command("ENG-1");
    expect(badges(plain)[0]).toEqual({ label: "In Progress", tone: "neutral" });
  });

  it("offers the buttons that fill the message or copy the link, as the settings choose", async () => {
    const both = start();
    await both.command("ENG-1");
    expect(buttons(both)).toEqual(
      expect.arrayContaining(["client:insert:ENG-1", `client:copy:${SITE_CLOUD}/browse/ENG-1`]),
    );
    harness?.cleanup();
    const copy = start({ clientButtons: ["copy"] });
    await copy.command("ENG-1");
    expect(buttons(copy).some((id) => id.startsWith("client:insert:"))).toBe(false);
    harness?.cleanup();
    const none = start({ clientButtons: [] });
    await none.command("ENG-1");
    expect(buttons(none).some((id) => id.startsWith("client:"))).toBe(false);
  });

  it("explains a client button that reached the package instead of the client", async () => {
    const h = start();
    await h.command("ENG-1");
    await h.press("client:insert:ENG-1");
    expect(h.panel()).toContain("Buttons that fill the message");
  });

  it("Open and Link work from the list; Close drops the issue", async () => {
    const h = start();
    await h.command();
    await h.press("open:ENG-2");
    expect(h.panel()).toContain("ENG-2 Add dark mode");
    await h.press("close");
    expect(h.panel()).not.toContain("Jarod K ·");
    await h.press("link:ENG-2");
    expect(h.panel()).toContain("Linked to this session");
    expect(h.panel()).toContain(
      "Linked this session to ENG-2 Add dark mode (To Do). Branch name for it: eng-2-add-dark-mode.",
    );
  });

  it("stages a comment, a move and a new issue from the command, each waiting for Post", async () => {
    const h = start({ project: "eng" });
    await h.command("comment ENG-1 Looks good to me");
    expect(h.panel()).toContain("Approve: Comment on ENG-1");
    expect(h.panel()).toContain("Looks good to me");
    await h.command("move ENG-1 Done");
    expect(h.panel()).toContain("Approve: Move ENG-1 to Done");
    await h.command("create Fix the footer");
    expect(h.panel()).toContain("Approve: Create issue");
    await h.command("create OPS: Rotate keys");
    expect(h.panel()).toContain("OPS");
    expect(h.mutations()).toEqual([]);
    const approvals = h.panelIds().filter((id) => id.startsWith("approve-"));
    expect(approvals).toHaveLength(4);
    await h.press(approvals[3] ?? "");
    expect(h.mutations()).toHaveLength(1);
    expect(h.mutations()[0]?.body).toMatchObject({
      fields: { project: { key: "OPS" }, summary: "Rotate keys" },
    });
  });

  it("tells a wrong command from a right one, and an unknown issue from the server", async () => {
    const h = start();
    await h.command("what");
    expect(h.panel()).toContain("Use /jira, /jira ENG-12");
    await h.command("ENG-404");
    expect(h.panel()).toContain("HTTP 404: Issue does not exist");
  });

  it("tells the person to connect before anything is read", async () => {
    const h = start({ destinations: [] });
    const answer = (await h.command()) as unknown as { status: string };
    expect(answer.status).toContain("Connect an HTTP API");
    expect(h.sent).toHaveLength(0);
  });

  it("works against Data Center: the v2 search under the context path", async () => {
    const dc = createHarness({ flavor: "datacenter" });
    harness = dc;
    await dc.command();
    expect(dc.panel()).toContain("In Progress (2)");
    expect(new URL(dc.sent[0]?.url ?? "").pathname).toBe("/jira/rest/api/2/search");
  });

  it("the node kinds a panel uses are exactly the ones it declares", async () => {
    const h = start();
    await h.command("ENG-1");
    // The harness rejects a publication whose declared kinds differ from the drawn ones.
    expect(h.panels.at(-1)?.required.toSorted()).toEqual(["badges", "button", "group", "text"]);
  });
});
