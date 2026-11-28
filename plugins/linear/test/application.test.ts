import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, SETTINGS } from "./harness.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (settings: Record<string, unknown> = {}) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings } });
  return harness;
};
type H = ReturnType<typeof createHarness>;
const shown = (h: H) => h.statuses.at(-1)?.root;

describe("linking an issue to the session", () => {
  it("shows the issue in the status line as a chip toned by its state type", async () => {
    const h = start();
    const done = await h.invoke("linear.link", { identifier: "eng-1" });
    expect(done).toMatchObject({ status: "linked", identifier: "ENG-1" });
    expect(shown(h)).toEqual({
      kind: "badges",
      nodeId: "linked",
      items: [{ label: "ENG-1 · In Progress", tone: "warning" }],
    });
    expect(h.statuses.at(-1)?.required).toEqual(["badges"]);
    expect(h.panel()).toContain("Linked to this session");
    expect(h.links.get("s")).toMatchObject({ identifier: "ENG-1", stateType: "started" });
  });

  it("follows the settings: format, tone colours, whether it shows at all", async () => {
    const formatted = start({ segmentFormat: "{identifier}: {title}" });
    await formatted.invoke("linear.link", { identifier: "ENG-1" });
    expect(shown(formatted)).toMatchObject({ items: [{ label: "ENG-1: Fix the header" }] });
    harness?.cleanup();
    const plain = start({ tones: false });
    await plain.invoke("linear.link", { identifier: "ENG-1" });
    expect(shown(plain)).toEqual({ kind: "text", nodeId: "linked", text: "ENG-1 · In Progress" });
    expect(plain.statuses.at(-1)?.required).toEqual(["text"]);
    harness?.cleanup();
    const hidden = start({ statusSegment: false });
    await hidden.invoke("linear.link", { identifier: "ENG-1" });
    expect(hidden.statuses.at(-1)).toBeUndefined();
    expect(hidden.links.get("s")?.identifier).toBe("ENG-1");
    harness?.cleanup();
    const danger = start({ stateTones: { started: "danger" } });
    await danger.invoke("linear.link", { identifier: "ENG-1" });
    expect(shown(danger)).toMatchObject({ items: [{ tone: "danger" }] });
  });

  it("unlinking clears the status line and the file", async () => {
    const h = start();
    await h.invoke("linear.link", { identifier: "ENG-1" });
    expect(await h.invoke("linear.link", { unlink: true })).toMatchObject({ status: "unlinked" });
    expect(shown(h)).toEqual({ kind: "text", nodeId: "linked", text: "" });
    expect(h.links.get("s")).toBeUndefined();
    expect(await h.invoke("linear.link", {})).toMatchObject({ status: "failed" });
  });

  it("keeps a link across restarts in a file of the package's own folder", async () => {
    const h = start();
    await h.command("link ENG-2");
    expect(h.links.get("s")).toMatchObject({ identifier: "ENG-2", state: "Todo" });
    expect(Object.keys(JSON.parse(readFileSync(`${h.dataFile()}`, "utf8")))).toEqual(["s"]);
    await h.command("unlink");
    expect(h.links.get("s")).toBeUndefined();
  });

  it("reports an issue that does not exist instead of linking it", async () => {
    const h = start();
    expect(await h.invoke("linear.link", { identifier: "ENG-404" })).toMatchObject({
      status: "failed",
      note: expect.stringContaining("not found"),
    });
    expect(h.links.get("s")).toBeUndefined();
  });
});

describe("request hooks", () => {
  it("note the linked issue to the model once per request, and not when the setting is off", async () => {
    const h = start();
    await h.invoke("linear.link", { identifier: "ENG-1" });
    const outcome = (await h.hook("model.before_request")) as unknown as {
      status: string;
      value: { instructions: string[] };
    };
    expect(outcome.status).toBe("replaced");
    expect(outcome.value.instructions[0]).toBe("base");
    expect(outcome.value.instructions[1]).toContain(
      "Linear issue ENG-1 “Fix the header” (state: In Progress)",
    );
    harness?.cleanup();
    const quiet = start({ linkInPrompt: false });
    await quiet.invoke("linear.link", { identifier: "ENG-1" });
    expect(await quiet.hook("model.before_request")).toEqual({ status: "unchanged" });
  });

  it("add nothing for a session with no link and never fail a request", async () => {
    const h = start();
    expect(await h.hook("model.before_request")).toEqual({ status: "unchanged" });
    harness?.cleanup();
    const unconnected = start({ destinations: [] });
    expect(await unconnected.hook("message.before_request")).toEqual({ status: "unchanged" });
  });

  it("show the status of the session that spoke when a message comes in", async () => {
    const h = start();
    await h.invoke("linear.link", { identifier: "ENG-1" });
    const before = h.statuses.length;
    await h.hook("message.before_request");
    // Unchanged text is not published twice.
    expect(h.statuses).toHaveLength(before);
  });
});
