import { describe, expect, it } from "vitest";
import { ACKED, INCIDENT } from "./fixtures.ts";
import { createHarness, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const status = async (h: Harness, text?: string) =>
  ((await h.command(text)) as unknown as { status: string }).status;
const tabLabel = (h: Harness, id: string) => h.nodes().find((node) => node.nodeId === id)?.label;

describe("/incidents", () => {
  it("tells how to connect while the package has no destinations", async () => {
    const h = start({}, { destinations: [] as never });
    expect(await status(h)).toMatch(/not connected/u);
  });

  it("lists open incidents as a phone-sized column: a button, tags and one line of facts a row", async () => {
    const h = start();
    expect(await status(h)).toBe("shown");
    expect(h.panel()).toContain("#1234 Checkout API 5xx rate above 5%");
    expect(h.panel()).toContain("triggered\nhigh\nP1");
    expect(h.panel()).toContain("Checkout API · 3h · Ana L");
    expect(h.panel()).toContain("Search · 4h · Jarod");
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([
        "tab:open",
        "tab:triggered",
        "tab:resolved",
        "tab:oncall",
        "open:0",
        "open:1",
        "refresh",
      ]),
    );
    expect(tabLabel(h, "tab:open")).toBe("● Open");
    const call = h.calls("GET /incidents")[0];
    expect(call?.query.getAll("statuses[]")).toEqual(["triggered", "acknowledged"]);
    expect(call?.query.get("sort_by")).toBe("urgency:desc,created_at:desc");
    expect(call?.headers["Accept"]).toBe("application/vnd.pagerduty+json;version=2");
  });

  it("colours the tags: status, urgency and priority", async () => {
    const h = start();
    await h.command();
    const badges = h.nodes().find((node) => node.nodeId === "row-0-tags");
    expect(badges?.items).toEqual([
      { label: "triggered", tone: "danger" },
      { label: "high", tone: "danger" },
      { label: "P1", tone: "danger" },
    ]);
    const second = h.nodes().find((node) => node.nodeId === "row-1-tags");
    expect(second?.items).toEqual([
      { label: "acknowledged", tone: "warning" },
      { label: "low", tone: "neutral" },
    ]);
  });

  it("draws the tags as text for a client without badges", async () => {
    const h = createHarness({ badges: false });
    await h.command();
    expect(h.nodes().some((node) => node.kind === "badges")).toBe(false);
    expect(h.panel()).toContain("triggered · high · P1");
  });

  it("shows the filters by word and by tab, resolved newest first", async () => {
    const h = start();
    await h.command("triggered");
    expect(h.calls("GET /incidents")[0]?.query.getAll("statuses[]")).toEqual(["triggered"]);
    expect(tabLabel(h, "tab:triggered")).toBe("● Triggered");
    await h.press("tab:resolved");
    const resolved = h.calls("GET /incidents")[1];
    expect(resolved?.query.getAll("statuses[]")).toEqual(["resolved"]);
    expect(resolved?.query.get("sort_by")).toBe("resolved_at:desc");
    expect(h.panel()).toContain("#1230 Disk space low on build-3");
    expect(h.panel()).toContain("Search · 26h · unassigned");
  });

  it("says when there is nothing, and when the host cut the answer or there are more", async () => {
    const h = start({ "GET /incidents": { body: { incidents: [], more: false } } });
    await h.command();
    expect(h.panel()).toContain("No open incidents.");
    const cut = start({
      "GET /incidents": { body: { incidents: [INCIDENT, ACKED], more: true }, truncated: true },
    });
    await cut.command();
    expect(cut.panel()).toContain("… 1+ more not shown");
    expect(cut.panel()).toContain("The host cut the answer at its size cap");
  });

  it("opens a row with its timeline oldest first, notes and the changes that fit its status", async () => {
    const h = start();
    await h.command();
    await h.press("open:0");
    expect(h.panel()).toContain("#1234 Checkout API 5xx rate above 5%");
    expect(h.panel()).toContain(
      "Checkout API · Ana L · Payments primary · 2025-11-21 09:00 (3h ago)",
    );
    expect(h.panel()).toContain(
      "11-21 09:00 Triggered through the API\n11-21 09:00 Assigned to Ana L\n11-21 09:00 Notified Ana L by push notification",
    );
    expect(h.panel()).toContain("Jarod · 11-21 09:05");
    expect(h.panel()).toContain("Rolling back the 14:02 deploy.");
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([
        "back",
        "client:open:" + INCIDENT.html_url,
        "acknowledge",
        "resolve",
        "compose",
      ]),
    );
    expect(h.calls("GET /incidents/Q2K8F1AB3C4D5/log_entries")[0]?.query.get("is_overview")).toBe(
      "true",
    );
  });

  it("offers Resolve only for an acknowledged incident, and nothing for a resolved one", async () => {
    const h = start();
    await h.command("Q3M9T0AKXYZ12");
    expect(h.panelIds()).toContain("resolve");
    expect(h.panelIds()).not.toContain("acknowledge");
    await h.command("Q4N0U1BLZAB34");
    expect(h.panelIds()).not.toContain("resolve");
    expect(h.panelIds()).not.toContain("acknowledge");
  });

  it("goes Back to the list it came from without asking again", async () => {
    const h = start();
    await h.command();
    await h.press("open:1");
    await h.press("back");
    expect(h.panel()).toContain("#1234 Checkout API 5xx rate above 5%");
    expect(h.calls("GET /incidents")).toHaveLength(1);
  });

  it("opens an incident by number from the list shown, and refuses one that is not there", async () => {
    const h = start();
    await h.command();
    await h.command("#1235");
    expect(h.panel()).toContain("#1235 Search latency p99 above 2s");
    expect(await status(h, "#9")).toMatch(/not in the list shown/u);
  });

  it("shows who is on call, by policy and level, with when the shift ends", async () => {
    const h = start();
    await h.command("oncall");
    expect(h.panel()).toContain("Ana L");
    expect(h.panel()).toContain(
      "Payments primary · level 1 · Payments weekdays · until 11-24 09:00",
    );
    expect(h.panel()).toContain("Payments primary · level 2");
    expect(tabLabel(h, "tab:oncall")).toBe("● On call");
    await h.press("tab:open");
    await h.press("tab:oncall");
    expect(h.calls("GET /oncalls")).toHaveLength(2);
  });

  it("reads again on Refresh, and refuses a press the panel no longer offers", async () => {
    const h = start();
    await h.press("refresh");
    expect(h.panel()).toContain("Use /incidents");
    await h.command();
    await h.press("refresh");
    expect(h.calls("GET /incidents")).toHaveLength(2);
    await h.press("open:9");
    expect(h.panel()).toContain("That row is no longer shown.");
    await h.press("bogus");
    expect(h.panel()).toContain("That action is no longer available.");
    await h.press("client:open:https://x.test/");
    expect(h.panel()).toContain("Buttons that open links");
  });

  it("refuses words it does not know", async () => {
    expect(await status(start(), "frobnicate")).toMatch(/^Use \/incidents/u);
  });

  it("reports PagerDuty's own error and the hint for a refused key", async () => {
    const h = start({
      "GET /incidents": {
        status: 401,
        body: { error: { message: "Unauthorized", code: 2006, errors: [] } },
      },
    });
    expect(await status(h)).toMatch(/HTTP 401: Unauthorized: PagerDuty refused the key/u);
  });

  it("stays inside the host's view limits with the most rows, longest titles and notes", async () => {
    const long = "x".repeat(2000);
    const many = Array.from({ length: 20 }, (_, at) => ({
      ...INCIDENT,
      id: `Q${at}AAAAAA`,
      incident_number: 100 + at,
      title: long,
    }));
    const h = start({
      "GET /incidents": { body: { incidents: many, more: true } },
      [`GET /incidents/${INCIDENT.id}/notes`]: {
        body: {
          notes: Array.from({ length: 20 }, (_, at) => ({
            id: `N${at}`,
            content: long,
            created_at: "2025-11-21T09:0" + (at % 10) + ":00Z",
            user: { summary: "Ana" },
          })),
        },
      },
    });
    // The harness refuses a published view over 128 nodes or 16 KiB.
    await h.command();
    expect(h.panelIds().length).toBeLessThanOrEqual(120);
    await h.command(INCIDENT.id);
    expect(h.panelIds()).toContain("compose");
  });
});
