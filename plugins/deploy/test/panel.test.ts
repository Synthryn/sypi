import { afterEach, expect, it } from "vitest";
import { interactionsOf, type Node } from "../src/nodes.ts";
import { app, cleanup, CONNECTED, FILES, folder } from "./helpers.ts";

afterEach(cleanup);
const ALL_FILES = { ...FILES.vercel, ...FILES.netlify, ...FILES.fly, ...FILES.cloudflare };
const rows = (t: ReturnType<typeof app>) => (t.node("deployments") as { rows: string[][] }).rows;

it("opens on the first project: provider, project and state counts as badges, a table of deployments", async () => {
  const t = app(folder(FILES.vercel));
  await t.open();
  expect(t.node("where")).toMatchObject({
    kind: "badges",
    items: [
      { label: "Vercel", tone: "info" },
      { label: "web", tone: "neutral" },
      { label: "✔ 1 ready", tone: "success" },
      { label: "◔ 1 building", tone: "info" },
      { label: "✖ 1 error", tone: "danger" },
    ],
  });
  expect(t.node("deployments")).toMatchObject({
    kind: "table",
    columns: [
      { label: "State" },
      { label: "Deploy" },
      { label: "Branch" },
      { label: "Commit" },
      { label: "Age" },
      { label: "URL" },
    ],
  });
  expect(rows(t)).toEqual([
    ["✔ ready", "AAAA1111B", "main", "0123456 Fix header", "5m", "web-aaaa.vercel.app"],
    ["✖ error", "CCCC2222D", "feat/x", "fedcba9 WIP", "3h", "web-cccc.vercel.app"],
    ["◔ building", "EEEE3333F", "preview", "", "30s", "web-eeee.vercel.app"],
  ]);
  expect(t.buttons()).toEqual(["refresh"]);
  expect(interactionsOf(t.panels.at(-1) ?? [])).toEqual(
    expect.arrayContaining(["table", "badges", "choice"]),
  );
});

it("without table or badges support the same facts are plain text", async () => {
  const t = app(folder(FILES.vercel), CONNECTED, { badges: false, table: false, code: false });
  await t.open();
  const text = t.texts().join("\n");
  expect(text).toContain("Vercel  ·  web  ·  ✔ 1 ready");
  expect(text).toMatch(/✔ ready\s+AAAA1111B\s+main/);
});

it("/deploy <provider> and /deploy <project> pick the project; an unknown word is said", async () => {
  const t = app(folder(ALL_FILES));
  await t.open("fly");
  expect(t.node("where")).toMatchObject({
    items: expect.arrayContaining([{ label: "Fly.io", tone: "info" }]),
  });
  expect(t.node("project")).toMatchObject({ selectedId: "fly:api" });
  await t.open("docs");
  expect(t.node("project")).toMatchObject({ selectedId: "cloudflare:docs" });
  await t.open("heroku");
  expect(t.texts().join("\n")).toContain("No project “heroku”. Found: vercel:web");
  expect((t.node("project") as { options: unknown[] }).options).toHaveLength(4);
});

it("choosing a project loads it; choosing a deployment loads its log; search filters without fetching", async () => {
  const t = app(folder(ALL_FILES));
  await t.open();
  await t.choose(
    "project",
    "netlify:" +
      (
        t.nodes().find((n) => n.nodeId === "project") as { options: { id: string }[] }
      ).options[1]?.id.split(":")[1],
  );
  expect(rows(t)[0]?.[1]).toBe("5f1e0000a");
  await t.choose("deployment", "5f1e0000aaaa");
  expect(t.node("detail-facts")).toMatchObject({ text: expect.stringContaining("main @ abcdef0") });
  expect(t.node("log")).toMatchObject({
    kind: "code",
    text: "12:00:01 PM: Starting build\n12:00:09 PM: Error: boom",
  });
  const requests = t.sent.length;
  await t.type("search", "error");
  expect(t.node("log")).toMatchObject({ text: "12:00:09 PM: Error: boom" });
  expect(t.node("log-note")).toMatchObject({ text: "1 of 1 lines" });
  await t.type("search", "zzz");
  expect(t.texts().join("\n")).toContain("No log line contains “zzz”.");
  expect(t.sent.length).toBe(requests);
  await t.type("search", "");
  expect(t.node("log")).toBeDefined();
});

it("the detail offers the actions of its provider, a copy button for the URL and no model route", async () => {
  const expected: Record<string, string[]> = {
    vercel: ["act:promote", "act:rollback", "act:redeploy"],
    netlify: ["act:promote", "act:redeploy"],
    fly: ["act:rollback", "act:redeploy"],
    cloudflare: ["act:rollback", "act:redeploy"],
  };
  for (const [provider, files] of Object.entries(FILES)) {
    const t = app(folder(files));
    await t.open();
    const first = (t.node("deployment") as { options: { id: string }[] }).options[0]?.id ?? "";
    await t.choose("deployment", first);
    expect(
      t.buttons().filter((id) => id.startsWith("act:")),
      provider,
    ).toEqual(expected[provider]);
    expect(t.buttons().some((id) => id.startsWith("client:copy:https://"))).toBe(true);
    expect(t.buttons().some((id) => id.startsWith("client:open:https://"))).toBe(true);
  }
});

const choose = async (t: ReturnType<typeof app>, id: string) => {
  await t.open();
  await t.choose("deployment", id);
};

it("promote is staged first: nothing is sent until Approve, and Cancel sends nothing", async () => {
  const t = app(folder(FILES.vercel));
  await choose(t, "dpl_CCCC2222DDDD");
  await t.press("act:promote");
  expect(t.writes()).toEqual([]);
  expect(t.node("approval")).toMatchObject({
    text: "Approve: Promote CCCC2222D to production on Vercel · web (feat/x @ fedcba9).",
  });
  expect(t.buttons()).toEqual(expect.arrayContaining(["approve", "cancel"]));
  expect(t.buttons()).not.toContain("act:promote");
  await t.press("cancel");
  expect(t.writes()).toEqual([]);
  expect(t.texts().join("\n")).toContain("Cancelled; nothing was sent.");
  expect(t.buttons()).toContain("act:promote");
  await t.press("approve");
  expect(t.writes()).toEqual([]);
  expect(t.texts().join("\n")).toContain("Nothing is waiting for approval.");
});

it("Vercel: approve sends the one promote / rollback / redeploy request, once", async () => {
  const t = app(folder(FILES.vercel));
  await choose(t, "dpl_AAAA1111BBBB");
  await t.press("act:promote");
  await t.press("approve");
  expect(t.writes().map((s) => [s.method, s.url, s.destination])).toEqual([
    [
      "POST",
      "https://api.vercel.com/v10/projects/prj_123/promote/dpl_AAAA1111BBBB?teamId=team_9",
      "d-post-api.vercel.com",
    ],
  ]);
  expect(t.texts().join("\n")).toContain("Vercel accepted promote of AAAA1111B to production.");
  await t.press("approve");
  expect(t.writes()).toHaveLength(1);
  await t.press("act:rollback");
  await t.press("approve");
  expect(t.writes().at(-1)?.url).toBe(
    "https://api.vercel.com/v9/projects/prj_123/rollback/dpl_AAAA1111BBBB?teamId=team_9",
  );
  await t.press("act:redeploy");
  await t.press("approve");
  const redeploy = t.writes().at(-1);
  expect(redeploy?.url).toBe("https://api.vercel.com/v13/deployments?forceNew=1&teamId=team_9");
  expect(JSON.parse(redeploy?.body ?? "{}")).toEqual({
    name: "web",
    deploymentId: "dpl_AAAA1111BBBB",
    target: "production",
  });
});

it("Netlify: publish restores the deploy; redeploy queues a new build of the site", async () => {
  const t = app(folder(FILES.netlify));
  await choose(t, "6a2f1111bbbb");
  await t.press("act:promote");
  await t.press("approve");
  expect(t.writes().at(-1)?.url).toBe(
    "https://api.netlify.com/api/v1/sites/site-1/deploys/6a2f1111bbbb/restore",
  );
  await t.press("act:redeploy");
  await t.press("approve");
  expect(t.writes().at(-1)).toMatchObject({
    url: "https://api.netlify.com/api/v1/sites/site-1/builds",
  });
  expect(t.texts().join("\n")).toContain("Netlify queued a new build of the site.");
});

it("Cloudflare: rollback and retry address the deployment under the account", async () => {
  const t = app(folder(FILES.cloudflare));
  await choose(t, "11111111-2222-3333-4444-555555555555");
  await t.press("act:rollback");
  await t.press("approve");
  const base =
    "https://api.cloudflare.com/client/v4/accounts/acc1/pages/projects/docs/deployments/11111111-2222-3333-4444-555555555555";
  expect(t.writes().at(-1)?.url).toBe(`${base}/rollback`);
  await t.press("act:redeploy");
  await t.press("approve");
  expect(t.writes().at(-1)?.url).toBe(`${base}/retry`);
});

it("Fly: rollback and redeploy run `fly deploy --image` of the release, never an API write", async () => {
  const t = app(folder(FILES.fly));
  await choose(t, "rel-2");
  await t.press("act:rollback");
  expect(t.cli).toEqual([]);
  await t.press("approve");
  expect(t.cli).toEqual([
    ["deploy", "--app", "api", "--image", "registry.fly.io/api:deployment-2", "--yes"],
  ]);
  expect(t.writes()).toEqual([]);
  expect(t.texts().join("\n")).toContain("Fly deployed the image of v2 (rollback).");
  await choose(t, "rel-1");
  await t.press("act:redeploy");
  await t.press("approve");
  expect(t.texts().join("\n")).toContain("Release v1 has no image to deploy.");
  expect(t.cli).toHaveLength(1);
});

it("a refused request is reported as not done, and the panel stays usable", async () => {
  const t = app(folder(FILES.vercel), CONNECTED, undefined, [
    {
      method: "POST",
      match: "/promote/",
      reply: { status: 403, body: { error: { message: "Forbidden" } } },
    },
  ]);
  await choose(t, "dpl_AAAA1111BBBB");
  await t.press("act:promote");
  await t.press("approve");
  const said = t.texts().join("\n");
  expect(said).toContain("Not done: HTTP 403 from api.vercel.com: Forbidden");
  expect(said).toContain("may not do this");
  expect(t.node("deployments")).toBeDefined();
});

it("without a POST destination an approved action fails in words and sends nothing", async () => {
  const readOnly = { destinations: CONNECTED.destinations.filter((d) => d.method === "GET") };
  const t = app(folder(FILES.vercel), readOnly);
  await choose(t, "dpl_AAAA1111BBBB");
  await t.press("act:redeploy");
  await t.press("approve");
  expect(t.texts().join("\n")).toContain("Not done: No network destination covers this API");
  expect(t.writes()).toEqual([]);
});

it("refresh re-reads; an unconnected provider shows its error line instead of a table", async () => {
  const t = app(folder(FILES.vercel), null);
  await t.open();
  expect(t.texts().join("\n")).toContain("Connect an HTTP API");
  expect(t.node("deployments")).toBeUndefined();
  expect(t.buttons()).toEqual(["refresh"]);
  const connected = app(folder(FILES.vercel));
  await connected.open();
  const before = connected.sent.length;
  await connected.press("refresh");
  expect(connected.sent.length).toBe(before + 1);
});

it("a workspace with nothing to deploy explains what is read", async () => {
  const t = app(folder());
  await t.open();
  expect(t.texts().join("\n")).toContain("No deployment project found.");
  expect(t.sent).toEqual([]);
});

it("truncation is said, and an unknown press is refused", async () => {
  const t = app(folder(FILES.vercel), CONNECTED, undefined, [
    {
      method: "GET",
      match: "/v6/deployments",
      reply: { status: 200, body: JSON.stringify(VERCEL_CUT), truncated: true },
    },
  ]);
  await t.open();
  expect(t.texts().join("\n")).toContain("cuts an API response at 4 KiB");
  await t.press("bogus");
  expect(t.texts().join("\n")).toContain("That action is no longer available.");
  await t.press("act:teleport");
  expect(t.texts().join("\n")).toContain("That action is no longer available.");
});
const VERCEL_CUT = {
  deployments: [{ uid: "dpl_ONE000000", state: "READY", url: "a.vercel.app", created: 1 }],
};

const count = (n: Node): number =>
  1 + (n.kind === "group" ? n.children.reduce((s, c) => s + count(c), 0) : 0);
const widest = (nodes: readonly Node[]): number =>
  Math.max(
    0,
    ...nodes.map((n) => (n.kind === "group" ? Math.max(n.children.length, widest(n.children)) : 0)),
  );

it("every published tree fits the host's limits", async () => {
  const t = app(folder(ALL_FILES));
  await t.open();
  await t.choose("deployment", "dpl_AAAA1111BBBB");
  expect(t.panels.length).toBeGreaterThan(1);
  expect(
    Math.max(...t.panels.map((panel) => panel.reduce((s, n) => s + count(n), 0))),
  ).toBeLessThan(120);
  expect(Math.max(...t.panels.map(widest))).toBeLessThanOrEqual(32);
});
