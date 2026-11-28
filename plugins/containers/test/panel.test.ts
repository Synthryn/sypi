import { afterEach, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

it("/containers draws the counts as badges, a table with state glyphs, and the unhealthy one flagged", async () => {
  const box = app(project());
  await box.command();
  expect(box.badges()).toEqual(["docker", "2 running", "1 stopped", "1 unhealthy"]);
  expect(box.tableRows()).toEqual([
    ["●", "web", "nginx:1.27", "Up 2 hours (healthy)", "0.0.0.0:8080->80/tcp"],
    ["⚠", "db", "postgres:16", "Up 2 hours (unhealthy)", "5432/tcp"],
    ["○", "old", "busybox", "Exited (0) 3 days ago", ""],
  ]);
});

it("glyph, row and tone settings change what is drawn", async () => {
  const box = app(project(), { runningGlyph: "▶", panelRows: 1 });
  await box.command();
  expect(box.tableRows()).toEqual([
    ["▶", "web", "nginx:1.27", "Up 2 hours (healthy)", "0.0.0.0:8080->80/tcp"],
  ]);
  expect(box.texts().join("\n")).toContain("2 more");
});

it("a client without badges, tables or code gets the same information as text", async () => {
  const box = app(project(), {}, { drawn: false });
  await box.command();
  expect(box.kinds()).not.toContain("table");
  expect(box.kinds()).not.toContain("badges");
  expect(box.texts().join("\n")).toContain("2 running");
  expect(box.texts().join("\n")).toMatch(/web\s+nginx:1\.27/u);
});

it("choosing a container shows its details; Logs shows the end of its log", async () => {
  const box = app(project(), { panelLogLines: 1 });
  await box.command();
  await box.press("select:aaaaaaaaaaaa");
  expect(box.buttons()).toEqual(
    expect.arrayContaining([
      "logs:aaaaaaaaaaaa",
      "restart:aaaaaaaaaaaa",
      "stop:aaaaaaaaaaaa",
      "client:copy:aaaaaaaaaaaa",
      "client:insert:web",
    ]),
  );
  await box.press("logs:aaaaaaaaaaaa");
  expect(box.code()).toEqual(["line two"]);
});

it("a change button shows the exact command and waits for Confirm; Cancel runs nothing", async () => {
  const project1 = project();
  const box = app(project1);
  await box.command();
  await box.press("select:aaaaaaaaaaaa");
  await box.press("stop:aaaaaaaaaaaa");
  expect(box.code()[0]).toMatch(/^docker stop web$/u);
  expect(project1.changes()).toEqual([]);
  await box.press("cancel");
  expect(project1.changes()).toEqual([]);
  expect(box.texts()).toContain("Cancelled.");
  await box.press("stop:aaaaaaaaaaaa");
  await box.press("confirm");
  expect(project1.changes()).toEqual(["stop|web|"]);
  expect(box.texts().join("\n")).toContain("stop web: done.");
});

it("confirmPanelActions off runs the press directly,", async () => {
  const project1 = project();
  const box = app(project1, { confirmPanelActions: false });
  await box.command();
  await box.press("select:cccccccccccc");
  await box.press("start:cccccccccccc");
  expect(project1.changes()).toEqual(["start|old|"]);
  await box.press("rm:cccccccccccc");
  expect(project1.changes()).toEqual(["start|old|", "rm|old|"]);
});

it("the other tabs list images, volumes, networks and compose with Up, Restart and Down", async () => {
  const project1 = project();
  const box = app(project1);
  await box.command("images");
  expect(box.tableRows()).toEqual([["nginx:1.27", "sha256abc", "187MB", "2 weeks ago"]]);
  await box.press("tab:compose");
  expect(box.tableRows()[0]?.[0]).toBe("web");
  expect(box.buttons()).toEqual(
    expect.arrayContaining(["compose:up", "compose:restart", "compose:down"]),
  );
  await box.press("compose:down");
  expect(box.code()[0]).toBe("docker compose -f compose.yaml down");
  await box.press("tab:networks");
  expect(box.tableRows()[0]?.[0]).toBe("bridge");
  expect(project1.changes().some((line) => line.includes("down"))).toBe(false);
});

it("a missing client shows why instead of an empty panel", async () => {
  const box = app(project(), { path: [], runtime: "nerdctl" });
  await box.command();
  expect(box.texts()[0]).toContain("nerdctl was not found");
});

it("a tool call refreshes an open panel", async () => {
  const box = app(project());
  await box.command();
  const before = box.panels.length;
  await box.call("containers.act", { action: "stop", names: ["web"] });
  expect(box.panels.length).toBeGreaterThan(before);
});

it("the status segment shows the running count, toned while a container is unhealthy, and follows its format settings", async () => {
  const box = app(project(), { statusSegment: true });
  await box.hook();
  expect(box.statuses.at(-1)).toEqual({ text: "2 running · 1 unhealthy", kind: "badges" });
  box.setConfig({
    statusSegment: true,
    unhealthyFormat: "{unhealthy}/{total} bad",
    unhealthyTone: "warning",
  });
  box.advance(60_000);
  await box.hook();
  expect(box.statuses.at(-1)?.text).toBe("1/3 bad");
});

it("the status segment is polled no more often than statusPollSeconds and hidden when off", async () => {
  const project1 = project();
  const box = app(project1, { statusSegment: true, statusPollSeconds: 30 });
  await box.hook();
  await box.hook();
  expect(project1.calls().filter((line) => line.startsWith("ps|"))).toHaveLength(1);
  box.advance(31_000);
  await box.hook();
  expect(project1.calls().filter((line) => line.startsWith("ps|"))).toHaveLength(2);
  const off = app(project());
  await off.hook();
  expect(off.statuses).toEqual([]);
});
