import { afterEach, expect, it } from "vitest";
import type { Node } from "../src/nodes.ts";
import { app, cleanup, flat, project } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);

const sources = [
  { name: "app", kind: "file", target: "logs/app.log" },
  { name: "other", kind: "file", target: "logs/other.log" },
];
const files = { "logs/other.log": "2026-11-28T11:59:00Z ERROR cache miss storm\n" };
const buttonLabel = (nodes: Node[], id: string) =>
  flat(nodes).flatMap((node) =>
    node.kind === "button" && node.nodeId === id ? [node.label] : [],
  )[0];

it("/logs shows counts, the grouped table, and pickers for the source and the level", async () => {
  const box = app(project(files), { sources });
  await box.command();
  expect(box.badges()).toEqual(
    expect.arrayContaining(["app", "6 matches", "4 error", "1 warn", "1 fatal"]),
  );
  expect(box.tableRows().map((row) => row.slice(1, 2).concat(row.slice(3)))).toEqual(
    expect.arrayContaining([["3", "db connection refused 10.0.0.5:5432 (attempt 1)"]]),
  );
  expect(box.buttons()).toEqual(
    expect.arrayContaining([
      "source:app",
      "source:other",
      "source:all",
      "level:any",
      "level:fatal",
      "toggle:group",
      "refresh",
      "tail",
    ]),
  );
});

it("an argument names the source and the text: /logs other cache searches there", async () => {
  const box = app(project(files), { sources });
  await box.command("other cache");
  expect(box.texts().join("\n")).toContain('Searching for "cache"');
  expect(box.tableRows()).toHaveLength(1);
  expect(box.tableRows()[0]?.at(-1)).toBe("cache miss storm");
  await box.command("app login");
  expect(box.tableRows()).toHaveLength(1);
  expect(box.tableRows()[0]?.at(-1)).toContain("login failed");
});

it("pressing a row shows its context and a button that asks the agent about it", async () => {
  const box = app(project(), { sources });
  await box.command();
  await box.press("pick:0");
  expect(box.code().join("\n")).toContain(
    "> 2026-11-28T10:00:05Z ERROR db connection refused 10.0.0.5:5432 (attempt 1)",
  );
  const ask = box.buttons().find((id) => id.startsWith("client:insert:"));
  expect(ask).toBe(
    "client:insert:Investigate this error from app (seen 3x, last 2026-11-28T10:30:00Z): db connection refused 10.0.0.5:5432 (attempt 1)",
  );
  expect(box.buttons().some((id) => id.startsWith("client:copy:db connection refused"))).toBe(true);
});

it("the question is cut to fit the button's id and the template is a setting", async () => {
  const long = `ERROR ${"very long message ".repeat(30)}end`;
  const box = app(project({ "logs/long.log": long }), {
    sources: [{ name: "l", kind: "file", target: "logs/long.log" }],
  });
  await box.command();
  await box.press("pick:0");
  const ask = box.buttons().find((id) => id.startsWith("client:insert:")) ?? "";
  expect(Buffer.byteLength(ask)).toBeLessThanOrEqual(240);
  expect(ask).toContain("very long message");
  box.setConfig({
    sources: [{ name: "l", kind: "file", target: "logs/long.log" }],
    askTemplate: "Why? {message}",
  });
  await box.press("pick:0");
  expect(box.buttons().find((id) => id.startsWith("client:insert:"))).toMatch(
    /^client:insert:Why\? very long/u,
  );
});

it("the level buttons, the source buttons and the group toggle change what is drawn", async () => {
  const box = app(project(files), { sources });
  await box.command();
  expect(box.tableRows()).toHaveLength(4);
  await box.press("level:fatal");
  expect(box.tableRows().map((row) => row.at(-1))).toEqual(["out of memory"]);
  await box.press("level:any");
  expect(box.tableRows()).toHaveLength(6);
  await box.press("source:other");
  expect(box.tableRows().map((row) => row.at(-1))).toEqual(["cache miss storm"]);
  await box.press("source:all");
  expect(box.badges()).toEqual(expect.arrayContaining(["all"]));
  await box.press("toggle:group");
  expect(box.tableRows()[0]).toHaveLength(3);
  expect(buttonLabel(box.latest(), "toggle:group")).toContain("group repeats");
});

it("glyphs, rows and the table follow the settings; a client without tables still gets text", async () => {
  const box = app(project(), { sources });
  await box.command();
  expect(box.tableRows().map((row) => row[0])).toContain("● error");
  box.setConfig({ sources, errorGlyph: "E!", panelRows: 2 });
  await box.press("refresh");
  expect(box.tableRows().map((row) => row[0])).toContain("E! error");
  expect(box.tableRows()).toHaveLength(2);
  expect(box.texts().join("\n")).toContain("more: raise panelRows");
  const plain = app(project(), { sources }, { drawn: false });
  await plain.command();
  expect(plain.texts().join("\n")).toContain("level");
  expect(plain.tableRows()).toEqual([]);
});

it("Tail starts a job for the chosen source; a missing source or a disabled plugin says so", async () => {
  const box = app(project(), { sources });
  await box.command();
  await box.press("tail");
  expect(box.effects.some((effect) => effect.kind === "job.register")).toBe(true);
  await eventually(() => expect(box.texts().join("\n").includes("Tailing app")).toBe(true));
  box.consumer.follows.shutdown();
  const none = app(project(), { sources: [] });
  await none.command();
  expect(none.texts().join("\n")).toContain("No log sources");
  const off = app(project(), { enabled: false });
  await off.command();
  expect(off.texts().join("\n")).toContain("turned off");
});
