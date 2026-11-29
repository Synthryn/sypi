import { afterEach, expect, it } from "vitest";
import { app, cleanup, CONNECTED, FILES, folder } from "./helpers.ts";

afterEach(cleanup);

it("deploy_status lists each provider's deployments with state, branch, commit, url and age", async () => {
  const t = app(folder({ ...FILES.vercel, ...FILES.netlify, ...FILES.fly, ...FILES.cloudflare }));
  const out = await t.call("deploy_status");
  expect(out).toMatchObject({ type: "deploys", ok: true, error: "", truncated: false });
  const by = Object.fromEntries(out.projects.map((p) => [p.provider, p]));
  expect(by.vercel?.deployments).toEqual([
    {
      id: "dpl_AAAA1111BBBB",
      label: "AAAA1111B",
      state: "ready",
      target: "production",
      branch: "main",
      commit: "0123456",
      message: "Fix header",
      url: "https://web-aaaa.vercel.app",
      age: "5m",
    },
    expect.objectContaining({ state: "error", target: "preview", branch: "feat/x", age: "3h" }),
    expect.objectContaining({ state: "building", age: "30s", url: "https://web-eeee.vercel.app" }),
  ]);
  expect(
    by.netlify?.deployments.map((d) => [d.state, d.target, d.branch, d.commit, d.age]),
  ).toEqual([
    ["ready", "production", "main", "abcdef0", "2h"],
    ["error", "deploy-preview", "fix", "1111111", "2d"],
    ["queued", "production", "main", "", "10s"],
  ]);
  expect(by.netlify?.deployments[0]?.url).toBe("https://5f1e0000aaaa--site.netlify.app");
  expect(
    by.cloudflare?.deployments.map((d) => [d.label, d.state, d.target, d.branch, d.commit]),
  ).toEqual([
    ["11111111", "ready", "production", "main", "abcdef0"],
    ["99999999", "building", "preview", "wip", "0000000"],
  ]);
  expect(by.fly?.deployments.map((d) => [d.label, d.state, d.url, d.message])).toEqual([
    ["v3", "ready", "https://api.fly.dev", "Release v3 created"],
    ["v2", "error", "https://api.fly.dev", "Release v2 created"],
    ["v1", "building", "https://api.fly.dev", ""],
  ]);
  expect(out["summary"]).toContain("vercel/web: ready");
});

it("sends the documented read requests, each through its own GET destination", async () => {
  const t = app(folder({ ...FILES.vercel, ...FILES.netlify, ...FILES.fly, ...FILES.cloudflare }));
  await t.call("deploy_status", { limit: 2 });
  expect(t.sent.map((s) => [s.method, s.url, s.destination])).toEqual([
    [
      "GET",
      "https://api.vercel.com/v6/deployments?limit=2&projectId=prj_123&teamId=team_9",
      "d-get-api.vercel.com",
    ],
    [
      "GET",
      "https://api.netlify.com/api/v1/sites/site-1/deploys?per_page=2",
      "d-get-api.netlify.com",
    ],
    ["POST", "https://api.fly.io/graphql", "d-post-api.fly.io"],
    ["GET", "https://api.cloudflare.com/client/v4/accounts?per_page=5", "d-get-api.cloudflare.com"],
    [
      "GET",
      "https://api.cloudflare.com/client/v4/accounts/acc1/pages/projects/docs/deployments?per_page=2",
      "d-get-api.cloudflare.com",
    ],
  ]);
  expect(JSON.parse(t.sent[2]?.body ?? "{}")).toMatchObject({
    variables: { app: "api", first: 2 },
  });
});

it("filters by provider and project, and refuses an unknown one with what exists", async () => {
  const t = app(folder({ ...FILES.vercel, ...FILES.fly }));
  const one = await t.call("deploy_status", { provider: "fly" });
  expect(one.projects.map((p) => p.provider)).toEqual(["fly"]);
  const none = await t.call("deploy_status", { project: "nope" });
  expect(none).toMatchObject({ ok: false });
  expect(none["error"]).toContain("vercel/web, fly/api");
  expect((await t.call("deploy_status", { provider: "heroku" }))["error"]).toContain(
    "provider is one of",
  );
  expect((await t.call("deploy_status", { extra: 1 }))["error"]).toBe("Invalid input");
  expect((await t.call("deploy_status", { limit: 99 }))["error"]).toContain(
    "whole number from 1 to 10",
  );
});

it("says so when the workspace deploys nowhere", async () => {
  const out = await app(folder()).call("deploy_status");
  expect(out).toMatchObject({ ok: false });
  expect(out["error"]).toContain("No deployment project found");
});

it("a provider that is not connected or refuses is reported per project, others still show", async () => {
  const onlyFly = { destinations: CONNECTED.destinations.filter((d) => d.url.includes("fly.io")) };
  const t = app(folder({ ...FILES.vercel, ...FILES.fly }), onlyFly);
  const out = await t.call("deploy_status");
  expect(out["ok"]).toBe(true);
  const [vercel, fly] = out.projects;
  expect(vercel).toMatchObject({ provider: "vercel", ok: false });
  expect(vercel?.error).toContain("Connect an HTTP API");
  expect(fly).toMatchObject({ provider: "fly", ok: true });
  const bad = app(folder(FILES.vercel), CONNECTED, undefined, [
    {
      method: "GET",
      match: "/v6/deployments",
      reply: { status: 401, body: { error: { message: "Not authorized" } } },
    },
  ]);
  const refused = await bad.call("deploy_status");
  expect(refused).toMatchObject({ ok: false });
  expect(refused["error"]).toContain("HTTP 401");
  expect(refused["error"]).toContain("Not authorized");
  expect(refused["error"]).toContain("token is missing");
});

it("keeps the deployments that arrived whole when the host cut the response", async () => {
  const whole = JSON.stringify({
    deployments: [{ uid: "dpl_ONE000000", state: "READY", url: "a.vercel.app", created: 1 }],
  });
  const cut = `${whole.slice(0, -2)},{"uid":"dpl_TWO","state":"REA`;
  const t = app(folder(FILES.vercel), CONNECTED, undefined, [
    { method: "GET", match: "/v6/deployments", reply: { status: 200, body: cut, truncated: true } },
  ]);
  const out = await t.call("deploy_status");
  expect(out["truncated"]).toBe(true);
  expect(out.projects[0]?.deployments.map((d) => d.id)).toEqual(["dpl_ONE000000"]);
});

it("deploy_logs reads each provider's log: newest deployment by default, tail and search applied", async () => {
  const t = app(folder({ ...FILES.vercel, ...FILES.netlify, ...FILES.fly, ...FILES.cloudflare }));
  const vercel = await t.call("deploy_logs", { provider: "vercel" });
  expect(vercel).toMatchObject({
    ok: true,
    provider: "vercel",
    deployment: "dpl_AAAA1111BBBB",
    state: "ready",
    matched: 3,
  });
  // Newest first on the wire, shown in order; colour codes are stripped.
  expect(vercel["text"]).toBe("pnpm build\nwarn: slow\nDone");
  expect(t.sent.at(-1)?.url).toBe(
    "https://api.vercel.com/v3/deployments/dpl_AAAA1111BBBB/events?direction=backward&limit=50&builds=1&teamId=team_9",
  );
  expect((await t.call("deploy_logs", { provider: "vercel", tail: 1 }))["text"]).toBe("Done");
  const searched = await t.call("deploy_logs", { provider: "vercel", search: "WARN" });
  expect(searched).toMatchObject({ text: "warn: slow", matched: 1 });
  expect((await t.call("deploy_logs", { provider: "netlify", deployment: "6a2f" }))["text"]).toBe(
    "12:00:01 PM: Starting build\n12:00:09 PM: Error: boom",
  );
  expect(t.sent.at(-1)?.url).toBe("https://api.netlify.com/api/v1/deploys/6a2f1111bbbb/log");
  expect((await t.call("deploy_logs", { provider: "cloudflare" }))["text"]).toBe(
    "11:00:01 Cloning repository\n11:00:05 Build failed: oops",
  );
  const fly = await t.call("deploy_logs", { provider: "fly" });
  expect(fly["text"]).toBe("11:59:00 iad listening on :8080\n11:59:30 iad GET /health 200");
});

it("deploy_logs takes an older deployment by id, needs a project when several exist, and fails in words", async () => {
  const t = app(folder({ ...FILES.vercel, ...FILES.fly }));
  const old = await t.call("deploy_logs", { provider: "vercel", deployment: "dpl_OLD" });
  expect(old).toMatchObject({ ok: true, deployment: "dpl_OLD", state: "unknown" });
  const many = await t.call("deploy_logs");
  expect(many).toMatchObject({ ok: false });
  expect(many["error"]).toContain("Name the project");
  const empty = app(folder(FILES.vercel), CONNECTED, undefined, [
    { method: "GET", match: "/v6/deployments", reply: { status: 200, body: { deployments: [] } } },
  ]);
  expect((await empty.call("deploy_logs"))["error"]).toBe("This project has no deployments.");
});

it("both tools are read only: nothing but GET (and Fly's GraphQL query) is ever sent", async () => {
  const t = app(folder({ ...FILES.vercel, ...FILES.netlify, ...FILES.fly, ...FILES.cloudflare }));
  await t.call("deploy_status");
  await t.call("deploy_logs", { provider: "fly" });
  await t.call("deploy_logs", { provider: "netlify" });
  expect(t.writes()).toEqual([]);
  expect(t.cli).toEqual([]);
});
