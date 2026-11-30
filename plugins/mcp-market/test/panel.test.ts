import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { interactionsOf } from "../src/nodes.ts";
import { app, cleanup, DESTINATION, folder } from "./helpers.ts";

afterEach(cleanup);

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const buttons = (t: ReturnType<typeof app>) =>
  t.nodes().flatMap((node) => (node.kind === "button" ? [node.nodeId] : []));

it("opens with cards: title, description, badges, the exact line it adds, needs, repository", async () => {
  const t = app(folder());
  await t.open("weather");
  expect(t.titles()).toEqual(["Weather"]);
  expect(t.node("card:0:badges")).toMatchObject({
    kind: "badges",
    items: [
      { label: "acme" },
      { label: "stdio" },
      { label: "Other" },
      { label: "verified", tone: "success" },
      { label: "4,200 installs" },
    ],
  });
  expect(t.node("card:0:runs")).toMatchObject({ text: "Adds: npx -y @acme/weather-mcp@1.2.0" });
  expect(t.node("card:0:needs")).toMatchObject({
    text: "Needs: WEATHER_API_KEY (secret), WEATHER_UNITS (optional)",
  });
  expect(t.node("card:0:repo")).toMatchObject({ text: "https://github.com/acme/weather-mcp" });
  expect(buttons(t)).toContain("install:0");
  expect(buttons(t)).toContain("client:open:https://github.com/acme/weather-mcp");
  expect(interactionsOf(t.panels.at(-1) ?? [])).toEqual(
    expect.arrayContaining(["badges", "choice", "input", "button"]),
  );
});

it("lists the servers before the registry notice, so a phone sees results first", async () => {
  const t = app(folder(), { config: {} });
  await t.open("weather");
  const ids = t.nodes().map((node) => node.nodeId);
  expect(ids).toContain("notice:0");
  expect(ids.indexOf("notice:0")).toBeGreaterThan(ids.indexOf("card:0"));
});

it("draws badges as one line of text where the client has none", async () => {
  const t = app(folder(), { badges: false });
  await t.open("weather");
  expect(t.node("card:0:badges")).toMatchObject({
    kind: "text",
    text: "acme  ·  stdio  ·  Other  ·  verified  ·  4,200 installs",
  });
});

it("search and category fields re-list; a blocked server shows why instead of Install", async () => {
  const t = app(folder(), { config: { destinations: [DESTINATION], showUnverified: true } });
  await t.open();
  await t.type("search", "acme");
  expect(t.titles()).toEqual(["Weather", "Needs path", "Templated"]);
  expect(t.node("card:1:blocked")).toMatchObject({ text: "Needs a value for folder." });
  expect(buttons(t).filter((id) => id.startsWith("install:"))).toEqual(["install:0"]);
  await t.choose("category", "files");
  expect(buttons(t).filter((id) => !id.startsWith("client:open:"))).toEqual([
    "category",
    "install:0",
  ]);
  await t.press("category");
  expect(t.titles()).toEqual(["Needs path"]);
  expect(t.node("category")).toMatchObject({ label: "Category: Files" });
});

it("install shows the exact entry and destination first; confirming writes only names of secrets", async () => {
  const t = app(
    folder({ ".mcp.json": JSON.stringify({ mcpServers: { keep: { command: "x" } }, other: 1 }) }),
  );
  await t.open("weather");
  await t.press("install:0");
  expect(t.writes).toEqual([]);
  const plan = t.node("plan:text") as { text: string };
  expect(plan.text).toContain("File: .mcp.json");
  expect(plan.text).toContain('"command": "npx"');
  expect(plan.text).toContain('"WEATHER_API_KEY": ""');
  expect(plan.text).toContain("Nothing is run");
  await t.press("confirm");
  expect(t.writes).toHaveLength(1);
  expect(t.writes[0]).toMatchObject({ kind: "workspace.write" });
  const written = JSON.parse(t.read(".mcp.json"));
  expect(written).toEqual({
    mcpServers: {
      keep: { command: "x" },
      weather: {
        command: "npx",
        args: ["-y", "@acme/weather-mcp@1.2.0"],
        env: { WEATHER_API_KEY: "", WEATHER_UNITS: "" },
      },
    },
    other: 1,
  });
  expect(t.node("plan")).toBeUndefined();
  expect(t.node("notice")).toMatchObject({ text: "Wrote weather to .mcp.json." });
});

it("a new file is bound to null, an existing one to its digest, and a changed one is refused", async () => {
  const existing = JSON.stringify({ mcpServers: {} });
  const fresh = app(folder());
  await fresh.open("tickets");
  await fresh.press("install:0");
  await fresh.press("confirm");
  expect(fresh.writes[0]).toMatchObject({ expectedDigest: null });
  expect(JSON.parse(fresh.read(".mcp.json")).mcpServers.tickets).toEqual({
    type: "http",
    url: "https://mcp.example.com/tickets",
  });

  const root = folder({ ".mcp.json": existing });
  const t = app(root);
  await t.open("tickets");
  await t.press("install:0");
  await t.press("confirm");
  expect(t.writes[0]).toMatchObject({ expectedDigest: digest(existing) });

  const root2 = folder({ ".mcp.json": existing });
  const racing = app(root2);
  await racing.open("tickets");
  await racing.press("install:0");
  writeFileSync(
    join(root2, ".mcp.json"),
    JSON.stringify({ mcpServers: { late: { command: "y" } } }),
  );
  await racing.press("confirm");
  expect(racing.writes).toEqual([]);
  expect(racing.node("notice")).toMatchObject({ text: expect.stringContaining("changed since") });
});

it("a declined write changes nothing and says so; cancel drops the plan", async () => {
  const root = folder();
  const t = app(root, { approve: false });
  await t.open("tickets");
  await t.press("install:0");
  await t.press("cancel");
  expect(t.node("plan")).toBeUndefined();
  await t.press("install:0");
  await t.press("confirm");
  expect(t.node("notice")).toMatchObject({ text: expect.stringContaining("nothing was changed") });
  expect(() => t.read(".mcp.json")).toThrow("ENOENT");
});

it("an unreadable config file is explained, not overwritten", async () => {
  const t = app(folder({ ".mcp.json": "{ // comment\n}" }));
  await t.open("tickets");
  await t.press("install:0");
  expect(t.node("notice")).toMatchObject({ text: expect.stringContaining("not plain JSON") });
  expect(t.writes).toEqual([]);
});

it("lists installed servers and turns them off, on and removes them through approved writes", async () => {
  const t = app(
    folder({
      ".mcp.json": JSON.stringify({
        mcpServers: {
          a: { command: "npx", args: ["-y", "pkg"] },
          b: { type: "http", url: "https://x.example/mcp" },
        },
      }),
    }),
  );
  await t.open("installed");
  expect(t.node("row:0")).toMatchObject({ label: "a" });
  expect(t.node("row:0:runs")).toMatchObject({ text: "npx -y pkg" });
  expect(t.node("row:1:runs")).toMatchObject({ text: "https://x.example/mcp" });
  await t.press("off:a");
  expect(JSON.parse(t.read(".mcp.json"))).toEqual({
    mcpServers: { b: { type: "http", url: "https://x.example/mcp" } },
    "x-sypi-disabled": { a: { command: "npx", args: ["-y", "pkg"] } },
  });
  expect(t.nodes().flatMap((n) => (n.kind === "group" ? [n.label] : []))).toEqual(["b", "a (off)"]);
  await t.press("on:a");
  expect(JSON.parse(t.read(".mcp.json")).mcpServers.a).toBeDefined();
  expect(JSON.parse(t.read(".mcp.json"))["x-sypi-disabled"]).toBeUndefined();
  await t.press("rm:b");
  expect(Object.keys(JSON.parse(t.read(".mcp.json")).mcpServers)).toEqual(["a"]);
  await t.press("rm:__proto__");
  expect(t.node("notice")).toMatchObject({ text: expect.stringContaining("no longer in") });
});

it("configPath chooses the file; a path outside the workspace is a configuration error", async () => {
  const t = app(folder(), {
    config: { destinations: [DESTINATION], configPath: ".cursor/mcp.json" },
  });
  await t.open("tickets");
  await t.press("install:0");
  expect(t.node("plan:text")).toMatchObject({
    text: expect.stringContaining("File: .cursor/mcp.json (new)"),
  });
  const bad = app(folder(), { config: { configPath: "../x.json" } });
  await expect(bad.open()).rejects.toThrow("configPath");
});
