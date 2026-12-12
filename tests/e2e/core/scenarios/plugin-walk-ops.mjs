// WALKTHROUGH Part 5b (integrations and ops) the way a person does it: each package's slash commands
// open a clear panel and each "Ask the agent to use <tool>" step shows a tool card, at 150x44 and at the
// phone's 45x60. Packages that need an account are walked up to the point one is needed.
import { createServer } from "node:http";
import { expect } from "../lib/expect.mjs";
import { seedPluginWorkspace } from "../lib/plugin-workspace.mjs";
import { command, ready, send } from "./kit.js";

const BAD =
  /undefined|NaN|\[object Object\]|TypeError|ENOENT|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/u;

/** An opened plugin card is titled with its package and tool, like every other plugin's. */
const TITLED = /[▾▸] [^\n]+ · [^\n]+/u;

/** What a card says when its tool had nothing to talk to: not installed, not connected, nothing found. */
const NOT_CONNECTED = /not connected|No \w+ destination covers|No HTTP API is connected/iu;

/** [plugin, [slash command, regex its panel shows]], [[tool, args, regex its card shows]]. `$URL` in a string is the loopback page. */
const WALKS = [];
const walk = (plugin, commands, tools) => WALKS.push({ plugin, commands, tools });

// search-fetch (24.1) is not walked here: it needs a configured fetch destination (without one web.fetch is a plain tool error).
walk(
  "research",
  [["research", /research/iu]],
  [["research.report", { question: "why" }, /cannot read the web/u]],
);
walk(
  "docs-lookup",
  [["docs", /docs|Docs|dependenc/u]],
  [
    ["docs.resolve", { package: "left-pad" }, /left-pad \(npm\)/u],
    ["docs.search", { package: "left-pad", query: "pad" }, /No registry is connected/u],
  ],
);
walk(
  "docs-gen",
  [["docs-gen", /docs-gen|README|api/iu]],
  [
    ["docs_gen_missing", { path: "src/index.ts" }, /undocumented symbol/u],
    [
      "docs_gen_apply",
      { path: "src/index.ts", entries: [{ symbol: "answer", summary: "The answer." }] },
      /1 doc comment written/u,
    ],
  ],
);
walk(
  "docs-preview",
  [["reader", /README|guide|reader/iu]],
  [["docs.check", {}, /2 documents, 0 links/u]],
);
walk(
  "web-preview",
  [["preview", /preview|dev server/iu]],
  [["preview.screenshot", {}, /dev server is not running/u]],
);
walk(
  "browser",
  [],
  [
    ["browser.open", { url: "$URL" }, /not configured; add it under destinations/u],
    ["browser.read", {}, /No page is open/u],
  ],
);
walk("init", [["init", /init|instructions/iu]], []);
walk(
  "http-client",
  [["http", /http|request/iu]],
  [
    ["http.request", { method: "GET", url: "$URL" }, /GET|200/u],
    ["http.get", { url: "$URL" }, /GET|200/u],
  ],
);
walk(
  "openapi",
  [["openapi", /Pets|listPets|openapi/iu]],
  [
    ["openapi_search", { query: "pets" }, /1 operation matches/u],
    ["openapi_describe", { id: "listPets" }, /List pets/u],
  ],
);
walk(
  "api-mock",
  [["mock", /mock/iu]],
  [
    ["mock.start", {}, /running at http/u],
    ["mock.stop", {}, /Stopped\./u],
  ],
);
walk(
  "database",
  [["db", /No database is connected/u]],
  [
    ["db.schema", {}, /No database is connected/u],
    ["db.query", { sql: "select 1" }, /No database is connected/u],
  ],
);
walk(
  "db-migrations",
  [["migrate", /migrat/iu]],
  [
    ["migrations.status", {}, /No migration tool found/u],
    ["migrations.apply", { action: "apply" }, /No migration tool found/u],
  ],
);
walk(
  "containers",
  [["containers", /containers|docker|podman/iu]],
  [
    ["containers.list", {}, /No docker, podman or nerdctl/u],
    ["containers.inspect", { kind: "container", name: "web" }, /No docker, podman or nerdctl/u],
  ],
);
walk(
  "kubernetes",
  [["k8s", /k8s|kubectl|Kubernetes/iu]],
  [
    ["k8s.contexts", {}, /kubectl is not installed/u],
    ["k8s.namespaces", {}, /kubectl is not installed/u],
  ],
);
walk(
  "terraform",
  [["tf", /terraform|tofu|tf/iu]],
  [
    ["tf.plan", {}, /Neither terraform nor tofu/u],
    [
      "tf.plan.summary",
      { digest: "0123456789abcdef0123456789abcdef" },
      /Neither terraform nor tofu|plan/u,
    ],
  ],
);
walk(
  "cloud",
  [["cloud", /cloud|aws|gcloud/iu]],
  [
    ["cloud.whoami", {}, /not installed/u],
    ["cloud.list", { kind: "instances" }, /No cloud client found/u],
  ],
);
walk(
  "logs-search",
  [["logs", /logs|boom/iu]],
  [
    ["logs.search", {}, /1 match in 1 distinct message/u],
    ["logs.tail", {}, /Logs search/u, "job"],
  ],
);
walk("otel", [["otel", /not connected|OpenTelemetry/u]], []);
walk(
  "port-manager",
  [["ports", /Port|Process|PID/u]],
  [
    ["ports.list", { filter: "node", limit: 1 }, /Port|port/u],
    ["ports.free", { port: 59999 }, /Nothing is listening on port 59999/u],
  ],
);
walk(
  "ssh-hosts",
  [["ssh", /ssh|host/iu]],
  [
    ["ssh.hosts", {}, /hosts \(\d+\)/u],
    ["ssh.exec", { host: "nowhere", command: "true" }, /Unknown host "nowhere"/u],
  ],
);
walk("security-scan", [["security", /security|scan/iu]], [["security.scan", {}, /no findings/u]]);
walk(
  "dep-updates",
  [
    ["deps", /deps|depend|outdated/iu],
    ["vulns", /vulnerab|OSV/iu],
  ],
  [
    ["deps.outdated", {}, /Nothing outdated/u],
    ["deps.upgrade", { package: "npm:nothing-here" }, /is not outdated here/u],
  ],
);
walk(
  "github",
  [
    ["pr", /GitHub is not connected/u],
    ["runs", /GitHub|runs/u],
  ],
  [
    ["github.repo.view", {}, NOT_CONNECTED],
    ["github.pr.list", {}, NOT_CONNECTED],
  ],
);
walk(
  "gitlab",
  [["gitlab", /GitLab|gitlab/u]],
  [
    ["gitlab_read", { kind: "merge_request" }, NOT_CONNECTED],
    ["gitlab_comment", { kind: "merge_request", number: 1, body: "hi" }, NOT_CONNECTED],
  ],
);
walk(
  "jira",
  [["jira", /Connect Jira/u]],
  [
    ["jira_search", {}, NOT_CONNECTED],
    ["jira_get", { key: "ENG-1" }, NOT_CONNECTED],
  ],
);
walk(
  "linear",
  [["linear", /Connect Linear/u]],
  [
    ["linear.team.list", {}, NOT_CONNECTED],
    ["linear.state.list", {}, NOT_CONNECTED],
  ],
);
walk(
  "confluence",
  [["confluence", /Confluence|Connect/u]],
  [
    ["confluence_search", {}, NOT_CONNECTED],
    ["confluence_read", { id: "1" }, NOT_CONNECTED],
  ],
);
walk(
  "notion",
  [["notion", /Connect Notion/u]],
  [
    ["notion_search", {}, NOT_CONNECTED],
    ["notion_read", { id: "x" }, NOT_CONNECTED],
  ],
);
walk(
  "slack",
  [["slack", /Connect Slack/u]],
  [
    ["slack_search", { query: "hi" }, NOT_CONNECTED],
    ["slack_read_channel", { channel: "general" }, NOT_CONNECTED],
  ],
);
walk(
  "discord",
  [["discord", /Connect Discord/u]],
  [
    ["discord_read_channel", {}, NOT_CONNECTED],
    ["discord_post", { channel: "general", text: "hi" }, NOT_CONNECTED],
  ],
);
walk("scheduler", [["schedule", /schedule|Scheduled|No /iu]], []);
walk("heartbeat", [["heartbeat", /Every 30 min/u]], []);

const SIZES = [
  [150, 44],
  [45, 60],
];

// One loopback page for every scenario that fetches a URL (the scripts are fixed before a scenario runs, so the port is too).
const page = createServer((_, res) => {
  res.setHeader("content-type", "text/html");
  res.end(
    "<html><head><title>Lantern</title></head><body><h1>Lantern</h1><p>A page.</p></body></html>",
  );
}).unref();
await new Promise((done) => page.listen(0, "127.0.0.1", done));
const URL = `http://127.0.0.1:${String(page.address().port)}/`;

/** Asks for a tool call, allows the host's approval card once, returns the screen once the answer arrived. */
async function askTool(app, key, done, job = false) {
  await send(app, key);
  await app.waitFor(
    (screen) => screen.text.some((row) => row.includes(done) || row.includes("Allow once")),
    {
      timeoutMs: 40000,
    },
  );
  // A plugin that writes a file raises two cards: the tool call, then the proposed change (a diff). One click answers each.
  if ((await app.find(done)).length === 0) {
    await app.click("Allow once");
    await app.waitFor(
      (screen) => screen.text.some((row) => row.includes(done) || /\+\d+ -\d+/u.test(row)),
      { timeoutMs: 60000 },
    );
    const [header] = (await app.screen()).text.filter((row) => /\+\d+ -\d+/u.test(row));
    if (header !== undefined && (await app.find("Allow once")).length > 0) {
      const path = header.match(/\/\S+/u)?.[0] ?? "";
      expect(
        path === "" || header.split(path).length === 2,
        `the diff card header repeats the path: ${header.trim()}`,
      );
      await app.click("Allow once");
    }
  }
  await app.waitFor(done, { timeoutMs: 60000 });
  // A followed job's clock keeps the screen moving.
  if (!job) await app.expectStable(undefined, { ms: 600 });
  // A card that succeeded starts folded to its title row: open it, as a person checking the card does.
  const folded = await app.find(/▸ .*[✓⚠]/u);
  if (folded.length > 0) {
    await app.click({ pattern: /▸ .*[✓⚠]/u, last: true });
    if (!job) await app.expectStable(undefined, { ms: 600 });
  }
  return (await app.screen()).text.join("\n");
}

const withUrl = (value) => JSON.parse(JSON.stringify(value).replaceAll("$URL", URL));

const scenarios = WALKS.map(({ plugin, commands, tools }) => ({
  id: `plugin-walk.ops-${plugin}`,
  area: "plugin-walk",
  title: `${plugin}: its slash commands and tool cards read clearly at 150x44 and 45x60`,
  timeoutMs: 115000,
  fixture: {
    plugins: [plugin],
    calm: true,
    scripts: Object.fromEntries(
      tools.map(([name, args], i) => [
        `call[${String(i)}]`,
        { steps: [{ tool: name, args: withUrl(args) }], final: `Done[${String(i)}].` },
      ]),
    ),
  },
  async run(t) {
    seedPluginWorkspace(t.fixture.workspace);
    {
      const app = await ready(t, { cols: 150, rows: 44 });
      for (const [i, [name, , shows, job]] of tools.entries()) {
        await t.step(`${name} at 150x44`, async () => {
          const text = await askTool(
            app,
            `call[${String(i)}]`,
            `Done[${String(i)}].`,
            job === "job",
          );
          expect(shows.test(text), `${name}: card lacks ${String(shows)}\n${text}`);
          expect(!BAD.test(text), `${name}: card shows ${String(BAD.exec(text))}\n${text}`);
          expect(TITLED.test(text), `${name}: card is not titled "<package> · <tool>"\n${text}`);
        });
        if (job === "job") {
          await t.step(`${name}: the Jobs tray lists it and Cancel stops it`, async () => {
            await command(app, "/jobs");
            await app.waitFor("Job", { timeoutMs: 8000 });
            await app.click({ text: "■", nth: 0 });
            await app.waitFor(/cancelled/iu, { timeoutMs: 15000 });
            await app.press("Esc");
            await app.expectStable(undefined, { ms: 500 });
          });
        }
      }
      for (const [cols, rows] of SIZES) {
        await t.step(`${String(cols)}x${String(rows)}: commands`, async () => {
          await app.resize(cols, rows);
          await app.expectStable(undefined, { ms: 400 });
          for (const [name, shows] of commands) {
            await command(app, `/${name}`);
            await app.waitFor(shows, { timeoutMs: 20000 });
            await app.expectStable(undefined, { ms: 1200 });
            const text = (await app.screen()).text.join("\n");
            expect(
              !BAD.test(text),
              `/${name} at ${String(cols)}: shows ${String(BAD.exec(text))}\n${text}`,
            );
            await app.press("Esc");
            await app.expectStable(undefined, { ms: 400 });
          }
        });
      }
      if (plugin === "port-manager") {
        // The table lists the whole machine, real paths included: end on a fresh chat. The runtime
        // answers /new later than the screen goes quiet, so wait for the old cards to go.
        await command(app, "/new");
        await app.waitGone(/Port manager ·/u, { timeoutMs: 20000 });
      }
    }
  },
}));

export default scenarios;
