import { afterEach, describe, expect, it } from "vitest";
import { createHarness, SETTINGS, type Route } from "./harness.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (settings: Record<string, unknown> = {}, routes: Route[] = []) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings }, routes });
  return harness;
};
type Outcome = { status: string; action: string; target: string; preview: string; note: string };
const waiting = async (h: ReturnType<typeof createHarness>) => {
  for (let tries = 0; tries < 50 && !h.panelIds().some((id) => id.startsWith("approve-")); tries++)
    await new Promise((done) => setTimeout(done, 5));
  return h.panelIds().find((id) => id.startsWith("approve-")) ?? "";
};

describe("changing an issue", () => {
  it("sends nothing until Post, then sends exactly the previewed body", async () => {
    const h = start();
    const call = h.invoke("errors.issue.update", {
      issue: "WEB-1A",
      status: "resolved",
      assignee: "ana",
    });
    const approve = await waiting(h);
    expect(approve).toMatch(/^approve-w\d+$/u);
    // The card names the change as it will be sent.
    expect(h.panel()).toContain("Approve: Update WEB-1A");
    expect(h.panel()).toContain("Status: unresolved → resolved");
    expect(h.panel()).toContain("Assignee: none → ana");
    expect(h.writes()).toHaveLength(0);
    await h.press(approve);
    const done = (await call) as unknown as Outcome;
    expect(done.status).toBe("posted");
    expect(done.note).toBe("WEB-1A is now resolved, assigned to ana");
    expect(h.writes()).toHaveLength(1);
    const [put] = h.writes();
    expect(put?.destination).toBe("tracker-put");
    expect(put?.url.pathname).toBe("/api/0/organizations/acme/issues/1001/");
    expect(JSON.parse(put?.body ?? "")).toEqual({ status: "resolved", assignedTo: "ana" });
    expect(put?.headers).toEqual({
      Accept: "application/json",
      "Content-Type": "application/json",
    });
    expect(h.panel()).toContain("Done: Update WEB-1A");
  });

  it("sends nothing on Discard and tells the model", async () => {
    const h = start();
    const call = h.invoke("errors.issue.update", { issue: "1001", status: "ignored" });
    await h.press((await waiting(h)).replace("approve", "discard"));
    expect(((await call) as unknown as Outcome).status).toBe("discarded");
    expect(h.writes()).toHaveLength(0);
  });

  it("expires without sending when nobody answers before the deadline", async () => {
    const h = start();
    const done = (await h.invoke(
      "errors.issue.update",
      { issue: "1001", status: "ignored" },
      3000,
    )) as unknown as Outcome;
    expect(done.status).toBe("expired");
    expect(h.writes()).toHaveLength(0);
    expect(h.panel()).not.toContain("Post");
  });

  it("resolves in the next release and unassigns", async () => {
    const h = start();
    const call = h.invoke("errors.issue.update", {
      issue: "2001",
      status: "resolved",
      inNextRelease: true,
      assignee: "none",
    });
    const approve = await waiting(h);
    expect(h.panel()).toContain("Assignee: Ana L → none");
    expect(h.panel()).toContain("(in the next release)");
    await h.press(approve);
    await call;
    expect(JSON.parse(h.writes()[0]?.body ?? "")).toEqual({
      status: "resolved",
      statusDetails: { inNextRelease: true },
      assignedTo: "",
    });
  });

  it("refuses what changes nothing or makes no sense, before showing anything", async () => {
    const h = start();
    await expect(
      h.invoke("errors.issue.update", { issue: "1001", status: "unresolved" }),
    ).rejects.toThrow(/nothing to change/u);
    await expect(
      h.invoke("errors.issue.update", { issue: "1001", status: "done" }),
    ).rejects.toThrow(/status is one of/u);
    await expect(
      h.invoke("errors.issue.update", { issue: "1001", status: "ignored", inNextRelease: true }),
    ).rejects.toThrow(/resolved only/u);
    await expect(h.invoke("errors.issue.update", { issue: "1001" })).rejects.toThrow(
      /nothing to change/u,
    );
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
  });

  it("refuses up front when no PUT destination covers the API", async () => {
    const h = start({ destinations: [SETTINGS.destinations[0]] });
    await expect(
      h.invoke("errors.issue.update", { issue: "1001", status: "resolved" }),
    ).rejects.toThrow(/No PUT destination covers/u);
  });

  it("reports a failed write as not confirmed, since it may have been applied", async () => {
    const h = start({}, [
      { method: "PUT", match: "/issues/", reply: { status: 502, body: { detail: "bad gateway" } } },
    ]);
    const call = h.invoke("errors.issue.update", { issue: "1001", status: "resolved" });
    await h.press(await waiting(h));
    const done = (await call) as unknown as Outcome;
    expect(done.status).toBe("failed");
    expect(done.note).toMatch(/Not confirmed: HTTP 502: bad gateway/u);
  });

  it("accepts a destination that withholds the body of a write as long as the status is 2xx", async () => {
    const h = start({}, [
      {
        method: "PUT",
        match: "/issues/",
        reply: { status: 200, body: "", withheld: "credentialed-response" },
      },
    ]);
    const call = h.invoke("errors.issue.update", { issue: "1001", status: "resolved" });
    await h.press(await waiting(h));
    expect(((await call) as unknown as Outcome).note).toBe("updated WEB-1A");
  });

  it("stages the same card from the panel's status buttons, and Post refreshes the opened issue", async () => {
    const h = start();
    await h.command("WEB-1A");
    expect(h.panelIds()).toContain("move:1001:0");
    expect(h.panel()).toContain("→ resolved");
    await h.press("move:1001:0");
    expect(h.panel()).toContain("Status: unresolved → resolved");
    // The card that waits for an answer sits above the issue it is about.
    const ids = h.panelIds();
    expect(ids.findIndex((id) => id.startsWith("write-"))).toBeLessThan(ids.indexOf("opened"));
    expect(h.writes()).toHaveLength(0);
    await h.press(await waiting(h));
    expect(JSON.parse(h.writes()[0]?.body ?? "")).toEqual({ status: "resolved" });
    expect(h.panel()).toContain("Done: Update WEB-1A");
  });
});
