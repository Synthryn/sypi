import { matchesToolSchema } from "sypi/sdk/contributions";
import { afterEach, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { parseRegistry } from "../src/registry.ts";
import { app, cleanup, DESTINATION, FIXTURE, folder, REGISTRY } from "./helpers.ts";

afterEach(cleanup);

const tool = manifest.tools[0] as unknown as { inputSchema: never; outputSchema: never };
const valid = (input: unknown, out: unknown) => {
  expect(matchesToolSchema(tool.inputSchema, input as never)).toBe(true);
  expect(
    matchesToolSchema(tool.outputSchema, out as never),
    JSON.stringify(out).slice(0, 400),
  ).toBe(true);
};
type Row = { name: string; transport: string; verified: boolean; adds: string; blocked: string };
const rows = (out: Record<string, unknown>) => out["servers"] as (Row & Record<string, unknown>)[];

it("the manifest names the command with an icon and aliases, and a read-only tool", () => {
  expect(manifest.commands).toEqual([
    expect.objectContaining({ id: "mcp-market", icon: "plug", aliases: ["mcpm", "servers"] }),
  ]);
  expect(manifest.tools.map((item) => item.contributionId)).toEqual(["mcp_market_search"]);
  expect(manifest.tools[0]?.consent.readOnly).toBe(true);
  expect(manifest.requestedCapabilities).toEqual([
    "network.request",
    "presentation.publish",
    "workspace.write",
  ]);
});

it("parses registry entries: publisher, transport, needs, install count, exact command", () => {
  const found = Object.fromEntries(parseRegistry(JSON.stringify(FIXTURE)).map((s) => [s.name, s]));
  expect(found["io.github.acme/weather"]).toMatchObject({
    publisher: "acme",
    verified: true,
    installs: 4200,
    launch: { kind: "stdio", command: "npx", args: ["-y", "@acme/weather-mcp@1.2.0"] },
    needs: [
      { kind: "env", name: "WEATHER_API_KEY", secret: true, required: true },
      { kind: "env", name: "WEATHER_UNITS", secret: false, required: false },
    ],
  });
  expect(found["com.example/tickets"]).toMatchObject({
    launch: { kind: "http", url: "https://mcp.example.com/tickets" },
    needs: [{ kind: "header", name: "Authorization", secret: true }],
  });
  expect(found["io.github.nobody/mystery"]).toMatchObject({
    verified: false,
    launch: { command: "uvx", args: ["mystery-db==0.0.1"] },
  });
  expect(found["io.github.acme/needs-path"]?.blocked).toBe("Needs a value for folder.");
  expect(found["io.github.acme/templated"]?.blocked).toBe("The address has variables to fill in.");
  expect(() => parseRegistry("<html>")).toThrow("did not answer with JSON");
});

it("searches the registry and the curated list, hides unverified servers by default", async () => {
  const t = app(folder());
  const input = { query: "weather" };
  const out = await t.call(input);
  valid(input, out);
  expect(rows(out).map((row) => row.name)).toEqual(["io.github.acme/weather"]);
  expect(t.gets).toEqual([`${REGISTRY}v0.1/servers?limit=100&search=weather`]);
  expect(rows(out)[0]).toMatchObject({
    transport: "stdio",
    installs: 4200,
    adds: "npx -y @acme/weather-mcp@1.2.0",
    source: "registry",
  });

  const hidden = await t.call({ query: "database helper" });
  expect(rows(hidden)).toEqual([]);
  t.nextConfig({ destinations: [DESTINATION], showUnverified: true });
  const shown = await t.call({ query: "database helper" });
  expect(rows(shown).map((row) => [row.name, row.verified])).toEqual([
    ["io.github.nobody/mystery", false],
  ]);
});

it("filters by transport and category, and the setting narrows the categories offered", async () => {
  const t = app(folder());
  const remote = await t.call({ transport: "http", limit: 50 });
  valid({}, remote);
  expect(rows(remote).every((row) => row.transport === "http")).toBe(true);
  expect(rows(remote).map((row) => row.name)).toContain("com.example/tickets");
  const files = await t.call({ category: "files" });
  expect(rows(files).map((row) => row.name)).toEqual(["filesystem", "io.github.acme/needs-path"]);
  t.nextConfig({ destinations: [], categories: ["web"], useRegistry: false });
  const only = await t.call({ limit: 50 });
  expect(rows(only).map((row) => row.name)).toEqual(["fetch", "playwright"]);
});

it("falls back to the bundled list with a notice when the registry cannot be asked", async () => {
  const none = app(folder(), { config: {} });
  const out = await none.call({ query: "git" });
  valid({}, out);
  expect(out["notices"]).toEqual([expect.stringContaining("Connect an HTTP API")]);
  expect(rows(out).map((row) => row.name)).toContain("git");
  expect(none.gets).toEqual([]);

  const down = app(folder(), { pages: {} });
  const failed = await down.call({ query: "git" });
  expect(failed["notices"]).toEqual([
    `${REGISTRY}: https://registry.modelcontextprotocol.io/v0.1/servers?limit=100&search=git answered 503.`,
  ]);
  expect(rows(failed).map((row) => row.name)).toContain("git");

  const offline = app(folder(), { config: { useRegistry: false } });
  await offline.call({ query: "git" });
  expect(offline.gets).toEqual([]);
});

it("a bad argument is a result, not a failed call", async () => {
  const t = app(folder());
  for (const input of [{ category: "nope" }, { transport: "ws" }, { limit: 0 }, { extra: 1 }]) {
    const out = await t.call(input);
    expect(out).toMatchObject({ ok: false, servers: [] });
    valid({}, out);
  }
});
