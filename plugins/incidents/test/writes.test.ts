import { describe, expect, it } from "vitest";
import { ACKED } from "./fixtures.ts";
import { createHarness, ID, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const NOTE = { id: ID, action: "note", note: "Rolling back.\n\n- a\n- “b”" };
const PUT = `PUT /incidents/${ID}`;
const NOTES = `POST /incidents/${ID}/notes`;
const sentWrites = (h: Harness) => h.sent.filter((entry) => !entry.call.startsWith("GET"));

/** The id of the first panel node whose id starts with `prefix`, waiting for the panel to show it. */
async function waitFor(h: Harness, prefix: string): Promise<string> {
  for (let tries = 0; tries < 200; tries++) {
    const found = h.panelIds().find((id) => id.startsWith(prefix));
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`no ${prefix} in ${h.panelIds().join(", ")}`);
}
interface Outcome {
  status: string;
  action: string;
  target: string;
  preview: string;
  note: string;
}

describe("incidents_update", () => {
  it("acknowledges: a card naming the incident and the request, nothing sent before Approve, then exactly the status", async () => {
    const h = start();
    const call = h.invoke("incidents_update", { id: ID, action: "acknowledge" });
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Acknowledge #1234");
    expect(h.panel()).toContain(
      `#1234 Checkout API 5xx rate above 5% · Checkout API · PUT https://api.pagerduty.test/incidents/${ID}`,
    );
    expect(h.panel()).toContain("Status: triggered → acknowledged\nAssigned: Ana L");
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    const done = (await call) as unknown as Outcome;
    expect(done).toMatchObject({ status: "posted", action: "Acknowledge #1234" });
    expect(done.note).toBe("#1234 is acknowledged");
    expect(h.calls(PUT)).toHaveLength(1);
    expect(h.calls(PUT)[0]?.body).toEqual({
      incident: { type: "incident_reference", status: "acknowledged" },
    });
    expect(h.calls(PUT)[0]?.destination).toBe("pd-put");
    expect(h.calls(PUT)[0]?.headers["Content-Type"]).toBe("application/json");
    expect(h.panel()).toContain("Done: Acknowledge #1234");
  });

  it("resolves an acknowledged incident", async () => {
    const h = start();
    const call = h.invoke("incidents_update", { id: ACKED.id, action: "resolve" });
    await h.press(await waitFor(h, "approve-"));
    expect(((await call) as unknown as Outcome).note).toBe("#1235 is resolved");
    expect(h.calls(`PUT /incidents/${ACKED.id}`)[0]?.body).toEqual({
      incident: { type: "incident_reference", status: "resolved" },
    });
  });

  it("adds a note: the exact text on the card, sent as the note's content", async () => {
    const h = start();
    const call = h.invoke("incidents_update", NOTE);
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Add a note to #1234");
    expect(h.panel()).toContain(NOTE.note);
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    const done = (await call) as unknown as Outcome;
    expect(done.note).toBe("noted on #1234 (note N3)");
    expect(h.calls(NOTES)[0]?.body).toEqual({ note: { content: NOTE.note } });
    expect(h.calls(NOTES)[0]?.destination).toBe("pd-post");
  });

  it("sends the From header on a change, and only when the setting names one", async () => {
    const h = start({}, { ...SETTINGS, from: "ana@acme.test" });
    const call = h.invoke("incidents_update", NOTE);
    await h.press(await waitFor(h, "approve-"));
    await call;
    expect(h.calls(NOTES)[0]?.headers["From"]).toBe("ana@acme.test");
    expect(h.sent.find((entry) => entry.call.startsWith("GET"))?.headers["From"]).toBeUndefined();
    const plain = start();
    const again = plain.invoke("incidents_update", NOTE);
    await plain.press(await waitFor(plain, "approve-"));
    await again;
    expect(plain.calls(NOTES)[0]?.headers["From"]).toBeUndefined();
  });

  it("sends nothing when the user discards, and tells the model", async () => {
    const h = start();
    const call = h.invoke("incidents_update", { id: ID, action: "resolve" });
    await h.press(await waitFor(h, "discard-"));
    expect(((await call) as unknown as Outcome).status).toBe("discarded");
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("expires without sending when nobody answers before the deadline", async () => {
    const h = start();
    const done = (await h.invoke("incidents_update", NOTE, 3010)) as unknown as Outcome;
    expect(done.status).toBe("expired");
    expect(sentWrites(h)).toHaveLength(0);
    expect(h.panel()).toContain("Expired: Add a note to #1234. Nothing was sent.");
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
  });

  it("reports a failure as not confirmed, with what PagerDuty said and the From hint", async () => {
    const h = start({
      [PUT]: {
        status: 400,
        body: {
          error: { message: "Invalid Input Provided", errors: ["Requester User Not Found"] },
        },
      },
    });
    const call = h.invoke("incidents_update", { id: ID, action: "acknowledge" });
    await h.press(await waitFor(h, "approve-"));
    const done = (await call) as unknown as Outcome;
    expect(done.status).toBe("failed");
    expect(done.note).toMatch(
      /Not confirmed: HTTP 400: Invalid Input Provided; Requester User Not Found: A change may need the From header/u,
    );
  });

  it("leaves a lost connection's outcome unknown rather than claiming it failed cleanly", async () => {
    const h = start({ [NOTES]: { failure: "failed" } });
    const call = h.invoke("incidents_update", NOTE);
    await h.press(await waitFor(h, "approve-"));
    expect(((await call) as unknown as Outcome).note).toMatch(/may have been delivered/u);
  });

  it("refuses before any card: a no-op, a resolved incident, a missing one, or malformed input", async () => {
    const h = start({
      [`GET /incidents/QNOSUCH1`]: { status: 404, body: { error: { message: "Not Found" } } },
    });
    await expect(
      h.invoke("incidents_update", { id: ACKED.id, action: "acknowledge" }),
    ).rejects.toThrow(/already acknowledged/u);
    await expect(
      h.invoke("incidents_update", { id: "Q4N0U1BLZAB34", action: "resolve" }),
    ).rejects.toThrow(/already resolved/u);
    await expect(
      h.invoke("incidents_update", { id: "Q4N0U1BLZAB34", action: "acknowledge" }),
    ).rejects.toThrow(/is resolved; it cannot be acknowledged/u);
    await expect(
      h.invoke("incidents_update", { id: "QNOSUCH1", action: "resolve" }),
    ).rejects.toThrow(/404/u);
    await expect(
      h.invoke("incidents_update", { id: ID, action: "note", note: "  " }),
    ).rejects.toThrow(/note is required/u);
    await expect(h.invoke("incidents_update", { id: ID, action: "delete" })).rejects.toThrow(
      /action is one of/u,
    );
    await expect(h.invoke("incidents_update", { action: "resolve" })).rejects.toThrow(
      /id is required/u,
    );
    await expect(h.invoke("incidents_update", { id: "a/b", action: "resolve" })).rejects.toThrow(
      /not an incident id/u,
    );
    await expect(h.invoke("incidents_update", { ...NOTE, note: "x".repeat(8001) })).rejects.toThrow(
      /limit is 8000/u,
    );
    await expect(
      h.invoke("incidents_update", { ...NOTE, note: "\u0001".repeat(3000) }),
    ).rejects.toThrow(/too long to send once encoded/u);
    expect(h.panels).toHaveLength(0);
  });

  it("refuses up front when no PUT (or POST) destination covers the API, without asking the user", async () => {
    for (const missing of ["PUT", "POST"]) {
      const h = start(
        {},
        {
          ...SETTINGS,
          destinations: SETTINGS.destinations.filter((entry) => entry.method !== missing),
        },
      );
      await expect(h.invoke("incidents_update", { id: ID, action: "resolve" })).rejects.toThrow(
        new RegExp(`No ${missing} destination covers`, "u"),
      );
      expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
    }
  });

  it("says how to connect when the package has no destinations", async () => {
    await expect(
      start({}, { destinations: [] as never }).invoke("incidents_update", NOTE),
    ).rejects.toThrow(/not connected/u);
  });
});

describe("what the panel proposes itself", () => {
  it("acknowledges from the button: a card, sent on Approve, and the incident read again", async () => {
    const h = start();
    await h.command(ID);
    await h.press("acknowledge");
    expect(h.panel()).toContain("Approve: Acknowledge #1234");
    expect(h.calls(PUT)).toHaveLength(0);
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(PUT)).toHaveLength(1);
    expect(h.calls(`GET /incidents/${ID}`).length).toBeGreaterThanOrEqual(2);
    expect(h.panel()).toContain("Done: Acknowledge #1234 (#1234 is acknowledged)");
  });

  it("resolves from the button, and Back after a change lists afresh", async () => {
    const h = start();
    await h.command();
    await h.press("open:0");
    await h.press("resolve");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(PUT)[0]?.body).toEqual({
      incident: { type: "incident_reference", status: "resolved" },
    });
    await h.press("back");
    expect(h.calls("GET /incidents")).toHaveLength(2);
  });

  it("adds a note from the field on the open incident; a refusal leaves the text in the field", async () => {
    const h = start();
    await h.command(ID);
    await h.type("compose", "On it");
    expect(h.panel()).toContain("Approve: Add a note to #1234");
    expect(h.calls(NOTES)).toHaveLength(0);
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(NOTES)[0]?.body).toEqual({ note: { content: "On it" } });
    expect(h.panel()).toContain("Done: Add a note to #1234");
    await h.type("compose", "   ");
    expect(h.panel()).toContain("note is required");
    expect(h.nodes().find((node) => node.nodeId === "compose")?.value).toBe("   ");
  });

  it("refuses a note from a list, a long text and the wrong field", async () => {
    const h = start();
    await h.command();
    await h.type("compose", "hi");
    expect(h.panel()).toContain("Open an incident first.");
    await expect(h.type("compose", "x".repeat(8001))).rejects.toThrow(/Unsupported/u);
    await expect(h.type("other", "x")).rejects.toThrow(/Unsupported/u);
  });

  it("discarding sends nothing; a newer card replaces an older panel card", async () => {
    const h = start();
    await h.command(ID);
    await h.press("resolve");
    await h.press(await waitFor(h, "discard-"));
    expect(sentWrites(h)).toHaveLength(0);
    await h.press("resolve");
    await h.type("compose", "x");
    expect(h.panelIds().filter((id) => id.startsWith("approve-"))).toHaveLength(1);
    expect(h.panel()).toContain("Add a note");
  });

  it("refuses a change the panel offers no longer, and one without a PUT destination", async () => {
    const h = start(
      {},
      {
        ...SETTINGS,
        destinations: SETTINGS.destinations.filter((entry) => entry.method !== "PUT"),
      },
    );
    await h.command(ID);
    await h.press("acknowledge");
    expect(h.panel()).toContain("No PUT destination covers");
    await h.command();
    await h.press("resolve");
    expect(h.panel()).toContain("That action is no longer available.");
  });
});
