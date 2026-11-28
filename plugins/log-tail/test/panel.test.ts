import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { app, cleanup, project, until } from "./helpers.ts";

vi.setConfig({ testTimeout: 20000 });
afterEach(cleanup);

const messages = (found: ReturnType<typeof app>) => found.tableRows().map((row) => row[2]);

async function opened(config: Record<string, unknown> = {}, files: Record<string, string> = {}) {
  const root = project(files);
  const found = app(root, config);
  await found.command("logs/app.log");
  return { root, found };
}

it("level buttons toggle one level each; the table follows; the badges count them", async () => {
  const { found } = await opened();
  expect(found.badges()).toEqual([
    "app.log",
    "Following",
    "4 error",
    "1 warn",
    "1 info",
    "1 debug",
  ]);
  await found.press("level:debug");
  await found.press("level:info");
  expect(messages(found).join("\n")).not.toContain("cache warm");
  expect(messages(found).join("\n")).not.toContain("server started");
  expect(found.labels()).toEqual(expect.arrayContaining(["info off", "debug off"]));
  await found.press("level:debug");
  expect(messages(found).join("\n")).toContain("cache warm");
  for (const level of ["fatal", "error", "warn", "debug", "other"])
    await found.press(`level:${level}`);
  expect(found.tableRows()).toEqual([]);
  expect(found.texts().join(" ")).toContain("No lines to show");
  found.tails.shutdown();
});

it("the levels setting decides what is shown at first, glyph settings what the table draws", async () => {
  const { found } = await opened({ levels: ["error", "fatal"], errorGlyph: "E" });
  expect(found.tableRows().map((row) => row[1])).toEqual([
    "E error",
    "E error",
    "E error",
    "E error",
  ]);
  found.setConfig({ levels: ["warn"] });
  await found.press("refresh");
  expect(messages(found)).toEqual(["2026-11-28T10:00:15Z WARN slow request took 2300ms"]);
  found.tails.shutdown();
});

it("/tail filter narrows by text, /tail regex by pattern, presets and Clear undo it, a bad pattern is refused", async () => {
  const { found } = await opened();
  await found.command("filter REFUSED");
  expect(messages(found)).toEqual([
    "2026-11-28T10:00:05Z ERROR db connection refused 10.0.0.5:5432",
  ]);
  expect(found.badges()).toContain("1 match");
  await found.command("regex ^2026.*(WARN|DEBUG)");
  expect(messages(found)).toHaveLength(2);
  await found.command("regex (");
  expect(found.texts().join(" ")).toContain("not a valid regular expression");
  expect(messages(found)).toHaveLength(2);
  await found.press("filter:clear");
  expect(messages(found)).toHaveLength(7);
  await found.press("preset:0");
  expect(
    messages(found).every((line) => /error|exception|fatal|panic|traceback/iu.test(line ?? "")),
  ).toBe(true);
  expect(found.buttons()).toContain("filter:clear");
  found.setConfig({ filters: [{ name: "slow", pattern: "slow request" }] });
  await found.press("filter:clear");
  expect(found.labels()).toContain("slow");
  await found.press("preset:0");
  expect(messages(found)).toEqual(["2026-11-28T10:00:15Z WARN slow request took 2300ms"]);
  found.tails.shutdown();
});

it("pause freezes what the panel shows while the tail keeps collecting; resume catches up", async () => {
  const { root, found } = await opened();
  await found.press("pause");
  appendFileSync(join(root, "logs/app.log"), "2026-11-28T10:09:00Z ERROR while paused\n");
  await until(() => (found.tails.get("t1")?.seq ?? 0) === 8);
  await found.press("refresh");
  expect(messages(found).join("\n")).not.toContain("while paused");
  expect(found.badges()).toContain("Paused · 1 new");
  expect(found.labels()).toContain("Resume");
  await found.press("resume");
  expect(messages(found).at(-1)).toContain("while paused");
  await found.command("pause");
  expect(found.badges()).toContain("Paused · 0 new");
  await found.command("resume");
  expect(found.labels()).toContain("Pause");
  found.tails.shutdown();
});

it("panelRows decides how many lines the table holds", async () => {
  const { found } = await opened({ panelRows: 2 });
  expect(found.tableRows()).toHaveLength(2);
  expect(found.buttons().filter((id) => id.startsWith("pick:"))).toHaveLength(2);
  found.setConfig({ panelRows: 4 });
  await found.press("refresh");
  expect(found.tableRows()).toHaveLength(4);
  found.tails.shutdown();
});

it("a picked line shows its surrounding lines; Ask puts a question with the lines around it in the message", async () => {
  const { found } = await opened({ contextLines: 1, askContext: 1 });
  await found.press("pick:2");
  expect(found.code()[0]).toBe(
    [
      "  1  2026-11-28T10:00:00Z INFO server started on port 8080",
      "> 2  2026-11-28T10:00:05Z ERROR db connection refused 10.0.0.5:5432",
      "  3      at connect (db.js:42)",
    ].join("\n"),
  );
  expect(found.buttons()).toContain("client:insert:payload:ask");
  const ask = found.latest().flatMap(function walk(node): string[] {
    return node.kind === "group"
      ? node.children.flatMap(walk)
      : node.kind === "text" && node.nodeId === "payload:ask"
        ? [node.text]
        : [];
  })[0];
  expect(ask).toContain(
    "Investigate this error from app.log (line 2): 2026-11-28T10:00:05Z ERROR db connection refused",
  );
  expect(ask).toContain("> 2  2026-11-28T10:00:05Z ERROR db connection refused 10.0.0.5:5432");
  expect(ask).toContain("  3      at connect (db.js:42)");
  expect(ask).not.toContain("charge failed");
  found.setConfig({ askTemplate: "Why? {message}", askContext: 0 });
  await found.press("pick:2");
  const short = found.latest().flatMap(function walk(node): string[] {
    return node.kind === "group"
      ? node.children.flatMap(walk)
      : node.kind === "text" && node.nodeId === "payload:ask"
        ? [node.text]
        : [];
  })[0];
  expect(short).toBe("Why? 2026-11-28T10:00:05Z ERROR db connection refused 10.0.0.5:5432");
  found.tails.shutdown();
});

it("askBytes cuts the question; the copy button carries the line", async () => {
  const { found } = await opened({ askBytes: 256, askContext: 20 });
  await found.press("pick:5");
  const ask = found.latest().flatMap(function walk(node): string[] {
    return node.kind === "group"
      ? node.children.flatMap(walk)
      : node.kind === "text" && node.nodeId === "payload:ask"
        ? [node.text]
        : [];
  })[0];
  expect(Buffer.byteLength(ask ?? "")).toBeLessThanOrEqual(256);
  expect(
    found.buttons().some((id) => id.startsWith("client:copy:") && id.includes("charge failed")),
  ).toBe(true);
  found.tails.shutdown();
});

it("bookmarks: mark a line, see only the bookmarks, remove one; they survive the buffer rolling over", async () => {
  const { root, found } = await opened({ bufferLines: 100 });
  await found.press("pick:5");
  await found.press("mark:5");
  expect(found.labels()).toContain("Remove bookmark");
  expect(found.badges()).toContain("1 bookmarked");
  expect(found.tableRows().find((row) => row[0] === "★ 5")).toBeDefined();
  appendFileSync(
    join(root, "logs/app.log"),
    Array.from({ length: 400 }, (_, at) => `INFO filler ${at}\n`).join(""),
  );
  await until(() => (found.tails.get("t1")?.seq ?? 0) >= 407);
  await found.press("refresh");
  expect(found.tails.get("t1")?.find(5)?.text).toContain("charge failed");
  await found.press("marks:toggle");
  expect(found.tableRows().map((row) => row[0])).toEqual(["★ 5"]);
  expect(found.labels()).toContain("Show all lines");
  await found.press("pick:5");
  expect(found.code()[0]).toContain("charge failed");
  await found.press("mark:5");
  expect(found.texts().join(" ")).toContain("No bookmarks yet");
  found.tails.shutdown();
});

it("bookmarkLimit caps the bookmarks", async () => {
  const { found } = await opened({ bookmarkLimit: 1 });
  await found.press("mark:2");
  await found.press("mark:3");
  expect(found.texts().join(" ")).toContain("1 bookmarks are kept");
  expect(found.tails.get("t1")?.marks.size).toBe(1);
  found.tails.shutdown();
});

it("with several tails the panel offers each; choosing one shows its lines", async () => {
  const { found } = await opened({}, { "logs/other.log": "ERROR other one\n" });
  await found.command("logs/other.log");
  expect(found.buttons()).toEqual(expect.arrayContaining(["tail:t1", "tail:t2"]));
  expect(messages(found)).toEqual(["ERROR other one"]);
  await found.press("tail:t1");
  expect(messages(found)[0]).toContain("server started");
  found.tails.shutdown();
});

it("a client without the optional node kinds still gets a panel the host accepts", async () => {
  const { found } = await opened();
  expect(found.latest().length).toBeGreaterThan(3);
  found.tails.shutdown();
});
