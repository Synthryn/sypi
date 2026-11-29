import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { branchName } from "../src/links.ts";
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
  it("shows the issue in the status line as a chip toned by its status category, and gives a branch name", async () => {
    const h = start();
    const done = await h.invoke("jira_link", { key: "eng-1" });
    expect(done).toMatchObject({ status: "linked", key: "ENG-1", branch: "eng-1-fix-the-header" });
    expect(shown(h)).toEqual({
      kind: "badges",
      nodeId: "linked",
      items: [{ label: "ENG-1 · In Progress", tone: "warning" }],
    });
    expect(h.statuses.at(-1)?.required).toEqual(["badges"]);
    expect(h.panel()).toContain("Linked to this session");
    expect(h.links.get("s")).toMatchObject({ identifier: "ENG-1", stateType: "indeterminate" });
  });

  it("follows the settings: format, tone colours, whether it shows at all", async () => {
    const formatted = start({ segmentFormat: "{identifier}: {title}" });
    await formatted.invoke("jira_link", { key: "ENG-1" });
    expect(shown(formatted)).toMatchObject({ items: [{ label: "ENG-1: Fix the header" }] });
    harness?.cleanup();
    const plain = start({ tones: false });
    await plain.invoke("jira_link", { key: "ENG-1" });
    expect(shown(plain)).toEqual({ kind: "text", nodeId: "linked", text: "ENG-1 · In Progress" });
    expect(plain.statuses.at(-1)?.required).toEqual(["text"]);
    harness?.cleanup();
    const hidden = start({ statusSegment: false });
    await hidden.invoke("jira_link", { key: "ENG-1" });
    expect(hidden.statuses.at(-1)).toBeUndefined();
    expect(hidden.links.get("s")?.identifier).toBe("ENG-1");
    harness?.cleanup();
    const danger = start({ stateTones: { indeterminate: "danger" } });
    await danger.invoke("jira_link", { key: "ENG-1" });
    expect(shown(danger)).toMatchObject({ items: [{ tone: "danger" }] });
  });

  it("unlinking clears the status line and the file", async () => {
    const h = start();
    await h.invoke("jira_link", { key: "ENG-1" });
    expect(await h.invoke("jira_link", { unlink: true })).toMatchObject({
      status: "unlinked",
      branch: "",
    });
    expect(shown(h)).toEqual({ kind: "text", nodeId: "linked", text: "" });
    expect(h.links.get("s")).toBeUndefined();
    expect(await h.invoke("jira_link", {})).toMatchObject({ status: "failed" });
  });

  it("keeps a link across restarts in a file of the package's own folder", async () => {
    const h = start();
    await h.command("link ENG-2");
    expect(h.links.get("s")).toMatchObject({ identifier: "ENG-2", state: "To Do" });
    expect(Object.keys(JSON.parse(readFileSync(h.dataFile(), "utf8")))).toEqual(["s"]);
    await h.command("unlink");
    expect(h.links.get("s")).toBeUndefined();
  });

  it("reports an issue that does not exist instead of linking it", async () => {
    const h = start();
    expect(await h.invoke("jira_link", { key: "ENG-404" })).toMatchObject({
      status: "failed",
      note: expect.stringContaining("HTTP 404"),
    });
    expect(h.links.get("s")).toBeUndefined();
  });

  it("names a branch after the key and a short slug of the summary", () => {
    expect(branchName({ identifier: "ENG-12", title: "Fix the header (again!)" })).toBe(
      "eng-12-fix-the-header-again",
    );
    expect(branchName({ identifier: "ENG-12", title: "!!!" })).toBe("eng-12");
    const long = branchName({ identifier: "ENG-1", title: "word ".repeat(30) });
    expect(long.length).toBeLessThanOrEqual(46);
    expect(long.endsWith("-")).toBe(false);
  });
});

describe("request hooks", () => {
  it("note the linked issue to the model once per request, and not when the setting is off", async () => {
    const h = start();
    await h.invoke("jira_link", { key: "ENG-1" });
    const outcome = (await h.hook("model.before_request")) as unknown as {
      status: string;
      value: { instructions: string[] };
    };
    expect(outcome.status).toBe("replaced");
    expect(outcome.value.instructions[0]).toBe("base");
    expect(outcome.value.instructions[1]).toContain(
      "Jira issue ENG-1 “Fix the header” (state: In Progress)",
    );
    harness?.cleanup();
    const quiet = start({ linkInPrompt: false });
    await quiet.invoke("jira_link", { key: "ENG-1" });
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
    await h.invoke("jira_link", { key: "ENG-1" });
    const before = h.statuses.length;
    await h.hook("message.before_request");
    // Unchanged text is not published twice.
    expect(h.statuses).toHaveLength(before);
  });
});
