import { describe, expect, it } from "vitest";
import { ACKED, INCIDENT } from "./fixtures.ts";
import { createHarness, SETTINGS, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
interface Out {
  type: string;
  summary: string;
  meta: { key: string; value: string }[];
  columns: string[];
  rows: string[][];
  text: string;
  truncated: boolean;
  notes: string[];
}
const read = async (h: ReturnType<typeof start>, input: unknown) =>
  (await h.invoke("incidents_read", input)) as unknown as Out;

describe("incidents_read", () => {
  it("lists open incidents as a table the model can use, with the id column", async () => {
    const h = start();
    const out = await read(h, { kind: "incidents" });
    expect(out.type).toBe("incidents.list");
    expect(out.summary).toBe("2 incidents (open)");
    expect(out.columns).toEqual([
      "Id",
      "Number",
      "Title",
      "Status",
      "Urgency",
      "Priority",
      "Service",
      "Assigned",
      "Created",
    ]);
    expect(out.rows[0]).toEqual([
      "Q2K8F1AB3C4D5",
      "#1234",
      "Checkout API 5xx rate above 5%",
      "triggered",
      "high",
      "P1",
      "Checkout API",
      "Ana L",
      "2025-11-21 09:00",
    ]);
    expect(out.rows[1]?.[5]).toBe("–");
    expect(h.calls("GET /incidents")[0]?.query.get("limit")).toBe("10");
  });

  it("filters by status and limit", async () => {
    const h = start();
    await read(h, { kind: "incidents", status: "resolved", limit: 3 });
    const call = h.calls("GET /incidents")[0];
    expect(call?.query.getAll("statuses[]")).toEqual(["resolved"]);
    expect(call?.query.get("limit")).toBe("3");
  });

  it("reads one incident: facts, timeline and notes, and draws it in the panel", async () => {
    const h = start();
    const out = await read(h, { kind: "incidents", id: INCIDENT.id });
    expect(out.type).toBe("incidents.incident");
    expect(out.meta).toContainEqual({ key: "Escalation policy", value: "Payments primary" });
    expect(out.meta).toContainEqual({ key: "Assigned", value: "Ana L" });
    expect(out.text).toContain("— 2025-11-21 09:00 Triggered through the API");
    expect(out.text).toContain("— Jarod 2025-11-21 09:05: Rolling back the 14:02 deploy.");
    expect(h.panel()).toContain("#1234 Checkout API 5xx rate above 5%");
  });

  it("reads who is on call", async () => {
    const h = start();
    const out = await read(h, { kind: "oncall" });
    expect(out.summary).toBe("2 on-call shifts now");
    expect(out.rows[0]).toEqual([
      "Payments primary",
      "1",
      "Payments weekdays",
      "Ana L",
      "2025-11-24 09:00",
    ]);
    expect(out.rows[1]).toEqual(["Payments primary", "2", "–", "Jarod", "–"]);
    expect(h.panel()).toContain("until 11-24 09:00");
  });

  it("says when rows are missing: more exist, or the host cut the answer (a half-read row is dropped)", async () => {
    const full = JSON.stringify({ incidents: [INCIDENT, ACKED], more: false });
    const h = start({
      "GET /incidents": { body: full.slice(0, full.length - 120), truncated: true },
    });
    const out = await read(h, { kind: "incidents" });
    expect(out.truncated).toBe(true);
    expect(out.rows).toHaveLength(1);
    const more = start({ "GET /incidents": { body: { incidents: [INCIDENT], more: true } } });
    expect((await read(more, { kind: "incidents" })).notes[0]).toMatch(/More exist/u);
  });

  it("refuses bad input and a missing key before asking PagerDuty", async () => {
    const h = start();
    await expect(read(h, { kind: "teams" })).rejects.toThrow(/kind is incidents or oncall/u);
    await expect(read(h, { kind: "incidents", limit: 26 })).rejects.toThrow(/at most 25/u);
    await expect(read(h, { kind: "incidents", status: "open,x" })).rejects.toThrow(
      /status is one of/u,
    );
    await expect(read(h, { kind: "incidents", id: "../notes" })).rejects.toThrow(
      /not an incident id/u,
    );
    await expect(read(h, { kind: "incidents", limit: 0 })).rejects.toThrow(/positive/u);
    expect(h.sent).toHaveLength(0);
    await expect(
      start({}, { destinations: [] as never }).invoke("incidents_read", { kind: "oncall" }),
    ).rejects.toThrow(/not connected/u);
  });

  it("explains an error and a withheld body", async () => {
    const h = start({
      [`GET /incidents/${INCIDENT.id}`]: {
        status: 404,
        body: { error: { message: "Not Found", code: 2100 } },
      },
      "GET /oncalls": { body: "", withheld: "credentialed" },
    });
    await expect(read(h, { kind: "incidents", id: INCIDENT.id })).rejects.toThrow(
      /HTTP 404: Not Found/u,
    );
    await expect(read(h, { kind: "oncall" })).rejects.toThrow(/withheld the response body/u);
  });

  it("sends no From header on a read, and no credentials of its own", async () => {
    const h = start({}, { ...SETTINGS, from: "ana@acme.test" });
    await read(h, { kind: "oncall" });
    expect(Object.keys(h.sent[0]?.headers ?? {}).toSorted()).toEqual(["Accept", "User-Agent"]);
  });
});
