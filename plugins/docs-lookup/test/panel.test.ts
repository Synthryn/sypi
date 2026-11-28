import { afterEach, expect, it } from "vitest";
import { interactionsOf, type Node } from "../src/panel.ts";
import { app, cleanup, homeFiles, WORKSPACE, type App } from "./helpers.ts";

afterEach(cleanup);

function machine(config: unknown = null): App {
  const t = app(WORKSPACE, config);
  homeFiles(t.home);
  return t;
}
const find = (t: App, nodeId: string): Node | undefined =>
  t.nodes().find((node) => node.nodeId === nodeId);
const labels = (t: App, nodeId: string) => {
  const node = find(t, nodeId);
  return node?.kind === "choice" ? node.options.map((option) => option.label) : [];
};

it("opens with the workspace's dependencies, filterable by name", async () => {
  const t = machine();
  await t.open();
  expect(find(t, "packages")).toMatchObject({
    label: expect.stringMatching(/^Packages \(\d+\)$/u),
  });
  expect(labels(t, "pick")).toContain("zod  npm 3.22.4  · local");
  expect(labels(t, "pick")).toContain("ms  npm 2.1.3  · registry");
  await t.type("filter", "re");
  expect(labels(t, "pick").length).toBeGreaterThan(0);
  expect(labels(t, "pick").every((label) => /re/iu.test(label.split(" ")[0] ?? ""))).toBe(true);
  await t.type("filter", "nothing-like-this");
  expect(t.texts()).toContain("No dependency matches.");
});

it("opens a package from the list: badges for its registry, version and source, then its first section", async () => {
  const t = machine();
  await t.open();
  const at = labels(t, "pick").findIndex((label) => label.startsWith("zod "));
  await t.choose("pick", `d${at}`);
  expect(find(t, "badges")).toMatchObject({
    items: [
      { label: "npm", tone: "info" },
      { label: "3.22.4", tone: "neutral" },
      { label: "local", tone: "success" },
    ],
  });
  expect(find(t, "package")).toMatchObject({ label: "zod 3.22.4" });
  expect(t.texts()).toContain("Schema validation.");
});

it("opens the package named in /docs, or says why it cannot", async () => {
  const t = machine();
  await t.open("requests");
  expect(find(t, "package")).toMatchObject({ label: "requests 2.31.0" });
  await t.open("nonexistent-thing");
  expect(t.panels.at(-1)?.fallback).toContain("Say which registry");
  await t.type("open", "tokio");
  expect(t.texts().join("\n")).toContain("No registry is connected");
});

it("searches the open package and shows the best sections as a table, opening one on a pick", async () => {
  const t = machine();
  await t.open("zod");
  await t.type("query", "validate");
  expect(find(t, "hits")).toMatchObject({
    kind: "table",
    rows: [["readme/parsing-data", expect.stringContaining("validate")]],
  });
  expect(t.texts().join("\n")).toContain("Call `schema.parse(value)` to validate.");
  await t.type("query", "installation");
  await t.choose("section", "s1");
  expect(t.texts().join("\n")).toContain("Run `npm install zod`.");
  await t.type("query", "zzzz nothing");
  expect(t.texts()).toContain("Nothing matches “zzzz nothing”.");
});

it("draws declaration sections as highlighted code and prose as text", async () => {
  const t = machine();
  await t.open("zod");
  await t.type("query", "schema");
  const index = labels(t, "section").findIndex((label) => label.startsWith("function parse"));
  await t.choose("section", `s${index}`);
  expect(find(t, "code")).toMatchObject({
    kind: "code",
    language: "ts",
    text: expect.stringContaining("export declare function parse"),
  });
  expect(interactionsOf(t.panels.at(-1)?.children ?? [])).toEqual(
    expect.arrayContaining(["group", "badges", "table", "code", "choice", "input", "button"]),
  );
});

it("pages a long section by the configured number of lines", async () => {
  const lines = Array.from({ length: 30 }, (_, n) => `row ${n}`).join("\n");
  const t = app(
    { ...WORKSPACE, "node_modules/zod/README.md": `# Long\n\n${lines}` },
    { panelLines: 10 },
  );
  await t.open("zod");
  expect(
    t
      .texts()
      .find((text) => text.startsWith("row 0"))
      ?.split("\n"),
  ).toHaveLength(10);
  expect(find(t, "less")).toBeUndefined();
  await t.press("more");
  expect(t.texts().find((text) => text.startsWith("row 10"))).toContain("row 19");
  expect(find(t, "less")).toBeDefined();
  await t.press("more");
  await t.press("more");
  expect(find(t, "more")).toBeUndefined();
});

it("offers buttons that fill the message and copy the source, and closes the package", async () => {
  const t = machine();
  await t.open("zod");
  const buttons = t.nodes().flatMap((node) => (node.kind === "button" ? [node.nodeId] : []));
  expect(buttons).toContain("client:insert:Use docs.read on zod section readme/zod: ");
  expect(buttons).toContain("client:copy:node_modules/zod/README.md");
  expect(await t.press("client:copy:node_modules/zod/README.md")).toBeDefined();
  expect(t.texts().join("\n")).toContain("Your client does not run package buttons");
  await t.press("close");
  expect(find(t, "package")).toBeUndefined();
});

it("reports a stale action instead of failing", async () => {
  const t = machine();
  await t.open();
  await t.press("gone");
  expect(t.texts()).toContain("That action is no longer available.");
});
