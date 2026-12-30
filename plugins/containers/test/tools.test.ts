import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { app, cleanup, project } from "./helpers.ts";
import { failure } from "../src/result.ts";

afterEach(cleanup);
afterEach(() => vi.unstubAllEnvs());

const manifest = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
) as {
  tools: { contributionId: string; consent: { readOnly?: boolean; everyCall?: boolean } }[];
};

it("the tools that change anything ask on every call and the others are read-only", () => {
  const changing = ["containers.act", "containers.exec", "containers.compose", "containers.build"];
  expect(manifest.tools.length).toBeGreaterThan(0);
  for (const tool of manifest.tools)
    expect(tool.consent, tool.contributionId).toEqual(
      changing.includes(tool.contributionId)
        ? { family: "plugin", capability: "tool.invoke", everyCall: true }
        : { family: "plugin", capability: "tool.invoke", readOnly: true },
    );
});

it("lists containers as a table with stopped ones, and showStopped or all turns them off", async () => {
  const box = project();
  const on = app(box);
  const result = await on.call("containers.list");
  expect(result.columns).toEqual(["name", "image", "state", "status", "ports"]);
  expect(result.rows.map((row) => row[0])).toEqual(["web", "db", "old"]);
  expect(result.command).toMatch(/^docker ps -a --format /u);
  const off = app(box, { showStopped: false });
  expect((await off.call("containers.list")).rows.map((row) => row[0])).toEqual(["web", "db"]);
  expect((await on.call("containers.list", { all: false })).rows).toHaveLength(2);
  expect((await on.call("containers.list", { filter: "POST" })).rows.map((row) => row[0])).toEqual([
    "db",
  ]);
});

it("lists images, volumes, networks and the compose services", async () => {
  const box = app(project());
  expect((await box.call("containers.list", { kind: "images" })).rows).toEqual([
    ["nginx:1.27", "sha256abc", "187MB", "2 weeks ago"],
  ]);
  expect((await box.call("containers.list", { kind: "volumes" })).rows[0]?.[0]).toBe("pgdata");
  expect((await box.call("containers.list", { kind: "networks" })).rows[0]?.[2]).toBe("bridge");
  const compose = await box.call("containers.list", { kind: "compose" });
  expect(compose.rows).toEqual([["web", "shop-web-1", "running", "Up 1 hour", "8080->80/tcp"]]);
  expect(compose.command).toContain("compose -f compose.yaml ps");
});

it("a row limit setting cuts the list and says so", async () => {
  const result = await app(project(), { listLimit: 1 }).call("containers.list");
  expect(result.rows).toHaveLength(1);
  expect(result.truncated).toBe(true);
  expect(result.summary).toContain("3 containers, 1 shown");
});

it("inspect shows the facts, hides environment values, and showEnv reveals them", async () => {
  const box = project();
  const hidden = await app(box).call("containers.inspect", { name: "web" });
  const facts = Object.fromEntries(hidden.rows);
  expect(facts["state"]).toBe("running (healthy)");
  expect(facts["ports"]).toBe("8080->80/tcp");
  expect(facts["mounts"]).toBe("/srv/www:/usr/share/nginx/html");
  expect(hidden.text).not.toContain("hunter2");
  expect(hidden.text).toContain("API_KEY=[hidden]");
  const shown = await app(box, { showEnv: true }).call("containers.inspect", { name: "web" });
  expect(shown.text).toContain("API_KEY=hunter2");
});

it("logs read the configured tail, pass since and timestamps, and refuse a name that looks like a flag", async () => {
  const box = project();
  const on = app(box, { logTail: 7 });
  const result = await on.call("containers.logs", { name: "web", since: "10m", timestamps: true });
  expect(result.text).toContain("line one");
  expect(result.text).toContain("line two");
  expect(box.calls().at(-1)).toBe("logs|--tail|7|--since|10m|--timestamps|web|");
  expect((await on.call("containers.logs", { name: "web", tail: 3 })).command).toContain(
    "--tail 3",
  );
  const refused = await on.call("containers.logs", { name: "--all" });
  expect(refused).toMatchObject({ refused: true, status: "refused" });
  expect((await on.call("containers.logs", { name: "web", since: "-1h" })).refused).toBe(true);
});

it("stats are a table of the running containers", async () => {
  const result = await app(project()).call("containers.stats");
  expect(result.rows).toEqual([
    ["web", "0.50%", "12MiB / 1GiB", "1.17%", "1kB / 2kB", "0B / 0B", "5"],
  ]);
});

it("the context setting selects the engine", async () => {
  const box = project();
  await app(box, { context: "prod" }).call("containers.list", { kind: "images" });
  expect(box.calls().at(-1)).toMatch(/^--context\|prod\|images\|/u);
});

it("a missing client is a refusal that says what to do, and the runtime setting picks the client", async () => {
  const none = await app(project(), { path: [], runtime: "nerdctl" }).call("containers.list");
  expect(none.refused).toBe(true);
  expect(none.summary).toContain("nerdctl was not found");
  const off = await app(project(), { enabled: false }).call("containers.list");
  expect(off.summary).toContain("turned off");
});

it("a failure in the command sandbox says so, however long the client's own message is", async () => {
  vi.stubEnv("SYPI_PLUGIN_SANDBOX_NOTE", "held by the sandbox");
  const failed = failure("docker ps", {
    code: 1,
    stdout: "",
    stderr: "x".repeat(2000),
    truncated: false,
    timedOut: false,
    aborted: false,
  });
  expect(failed.summary).toMatch(/^docker ps exited 1: x+[^]*held by the sandbox$/u);
  expect(failed.text).toContain("held by the sandbox");
});

it("changing tools run the exact arguments, without a shell, and report failures with the client's exit code", async () => {
  const box = project();
  const on = app(box);
  const stopped = await on.call("containers.act", {
    action: "stop",
    names: ["web", "db"],
    timeout: 5,
  });
  expect(stopped.command).toBe("docker stop -t 5 web db");
  expect(box.calls().at(-1)).toBe("stop|-t|5|web|db|");
  const failed = await on.call("containers.act", {
    action: "rm",
    names: ["bad"],
    force: true,
    volumes: true,
  });
  expect(failed).toMatchObject({ status: "failed", exitCode: 1, command: "docker rm -f -v bad" });
  expect(failed.text).toContain("no such container");
  const ran = await on.call("containers.exec", {
    name: "web",
    command: ["echo", "a;b", "$HOME"],
    user: "root",
  });
  expect(ran.text).toContain("exec output");
  expect(box.calls().find((line) => line.startsWith("exec|"))).toBe(
    "exec|-u|root|web|echo|a;b|$HOME|",
  );
  expect((await on.call("containers.act", { action: "stop", names: ["-v"] })).refused).toBe(true);
});

it("compose and build stay inside the workspace and name the exact command", async () => {
  const box = project();
  const on = app(box);
  const up = await on.call("containers.compose", { action: "up", build: true, services: ["web"] });
  expect(up.command).toBe("docker compose -f compose.yaml up -d --build web");
  const down = await on.call("containers.compose", { action: "down", volumes: true });
  expect(down.command).toBe("docker compose -f compose.yaml down -v");
  expect(
    (await on.call("containers.compose", { action: "up", file: "../elsewhere.yaml" })).refused,
  ).toBe(true);
  const built = await on.call("containers.build", {
    context: "app",
    tag: "shop:dev",
    noCache: true,
  });
  expect(built.command).toBe("docker build -t shop:dev --no-cache app");
  expect((await on.call("containers.build", { context: ".." })).summary).toContain(
    "outside the workspace",
  );
  expect((await on.call("containers.logs", { name: "web", tail: 0 })).refused).toBe(true);
  const none = await app(project({})).call("containers.list", { kind: "compose" });
  expect(none.summary).toContain("No compose file");
});

it("compose logs read the tail of the services' logs", async () => {
  const box = project();
  const result = await app(box, { logTail: 20 }).call("containers.compose.logs", {
    services: ["web"],
  });
  expect(result.text).toContain("served");
  expect(box.calls().at(-1)).toBe("compose|-f|compose.yaml|logs|--no-color|--tail|20|web|");
});

it("the compose approval card names the command that then runs, and runs nothing itself", async () => {
  const box = project();
  const on = app(box);
  const asked = { action: "up", build: true, services: ["web"] };
  const command = "docker compose -f compose.yaml up -d --build web";
  expect(await on.preview("containers.compose", asked)).toBe(`Runs: ${command}`);
  expect(on.effects).toEqual([]);
  expect((await on.call("containers.compose", asked)).command).toBe(command);
});
