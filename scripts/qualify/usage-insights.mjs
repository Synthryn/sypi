// Usage insights end to end on the real runtime: six weeks of history are written into the plugin's
// ledger (as if the plugin had been installed a while ago), then three scripted turns (an edit, a
// created file, a read) run with every approval allowed, so today's tool calls, approval waits and
// model requests come from real observer events. /insights shows the charts and cards, the period and
// model choices narrow the numbers, Export CSV and Export JSON write files into the workspace through
// an approved write, and the panel is captured at desktop and phone sizes, dark and Paper.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const BEFORE = "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n";
const AFTER = `${BEFORE}\nexport function farewell(name: string): string {\n  return \`Goodbye, \${name}!\`;\n}\n`;
const revision = `sha256:${createHash("sha256").update(BEFORE).digest("hex")}`;

export const scripts = {
  "add a farewell": {
    steps: [
      { tool: "edit", args: { path: "greet.ts", expectedRevision: revision, replacement: AFTER } },
    ],
    final: "Added farewell.",
  },
  "write the notes": {
    steps: [
      {
        tool: "write",
        args: {
          path: "NOTES.md",
          mode: "create",
          expectedRevision: "target-absent",
          content: "# Notes\n\n- farewell added\n",
        },
      },
    ],
    final: "Wrote the notes.",
  },
  "read the greeting": {
    steps: [{ tool: "read", args: { path: "greet.ts" } }],
    final: "It greets by name.",
  },
};

const DAY = 86_400_000;
const part = (value) => String(value).padStart(2, "0");
const keyOf = (at) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}`;
};
/** A small repeatable generator: the history looks the same on every run. */
function lcg(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

/** Forty-four days of earlier use: two projects, three models, six tools, with gaps for streaks. */
function history(now, project) {
  const random = lcg(11);
  const days = {};
  const sessions = {};
  for (let back = 1; back <= 44; back++) {
    if (back % 7 === 3 || back === 12) continue;
    const at = now - back * DAY;
    const projects = {};
    for (const name of random() < 0.25 ? [project, "docs-site"] : [project]) {
      const scale = 0.4 + random() * 1.6;
      const model = (n, input, output, usd, ms, provider) => ({
        p: provider,
        n: Math.round(n * scale),
        input: Math.round(input * scale),
        output: Math.round(output * scale),
        cacheRead: Math.round(input * scale * 0.45),
        cacheWrite: Math.round(input * scale * 0.05),
        usd: usd * scale,
        unpriced: 0,
        ms: Math.round(n * scale * ms),
        timed: Math.round(n * scale),
        slowest: Math.round(ms * 3.2),
        failed: random() < 0.2 ? 1 : 0,
        cancelled: random() < 0.1 ? 1 : 0,
      });
      const tool = (n, ms, failed = 0, refused = 0) => ({
        n: Math.round(n * scale),
        ok: Math.round(n * scale) - failed - refused,
        failed,
        refused,
        ms: Math.round(n * scale * ms),
        slowest: Math.round(ms * 4),
      });
      const asked = Math.round((3 + random() * 9) * scale);
      projects[name] = {
        req: {
          "fake-large": model(18, 61_000, 4_200, 0.62, 3800, "messages"),
          "fake-small": model(24, 18_000, 1_300, 0.06, 900, "chat-completions"),
          ...(random() < 0.5 ? { "fake-mini": model(9, 9_000, 600, 0.02, 600, "responses") } : {}),
        },
        tool: {
          command: tool(22, 2400, 3),
          read: tool(48, 40),
          edit: tool(17, 55, 1),
          write: tool(6, 70),
          search: tool(14, 130),
          "mcp-tool": tool(5, 900, 0, 1),
        },
        approvals: {
          asked,
          allowed: asked - 1,
          denied: 1,
          waitMs: asked * Math.round(2500 + random() * 9000),
          waited: asked,
          longest: Math.round(9000 + random() * 40_000),
        },
        compactions: random() < 0.3 ? 1 : 0,
        children: Math.round(random() * 3),
        childrenFailed: random() < 0.15 ? 1 : 0,
        blocked: random() < 0.1 ? 1 : 0,
        runs: Math.round(7 * scale),
        runMs: Math.round(7 * scale * 95_000),
        files: Math.round(15 * scale),
        lines: Math.round(240 * scale),
        hours: Array.from({ length: 24 }, (_, hour) =>
          hour >= 9 && hour <= 18 ? Math.round(random() * 8 * scale) : random() < 0.1 ? 1 : 0,
        ),
      };
      sessions[`seed-${back}-${name}`] = {
        first: at - 50 * 60_000,
        last: at,
        project: name,
        n: Math.round(40 * scale),
      };
    }
    days[keyOf(at)] = projects;
  }
  return { v: 1, days, sessions, seen: [] };
}

const panelNode = async ({ plugins }) => {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "usage-insights",
  );
  return views.at(-1)?.delivery.view.root;
};
const panelText = async (client) => JSON.stringify((await panelNode(client)) ?? "");
const images = async (client) => {
  const found = [];
  const walk = (node) => {
    if (node?.kind === "image") found.push(node.path);
    for (const child of node?.children ?? []) walk(child);
  };
  walk(await panelNode(client));
  return found;
};
const choose = async (client, nodeId, optionId) => {
  const found = await until(`the ${nodeId} choice`, () =>
    findAction(client, "usage-insights", new RegExp(`^${nodeId}$`, "u")),
  );
  await viewAction(client, found, { kind: "choice", optionId });
};

const PRICES = [{ model: "fake-model", input: 3, output: 15 }];
const requestCount = (text) => Number(/"label":"(\d+) requests?"/u.exec(text)?.[1] ?? 0);
/** Package settings go through the profile editor, as the Plugins settings page does. */
async function pluginSettings(client, value) {
  await client.peer.openProfileEditor(client.profileId);
  const guard = client.peer.getProfileEditorState(client.profileId)?.guard;
  await client.peer.setPluginSettings(
    client.profileId,
    [{ origin: "local:sypi-usage-insights", packageId: "usage-insights", value }],
    guard,
  );
  await client.peer.saveProfileEditor(
    client.profileId,
    client.peer.getProfileEditorState(client.profileId).guard,
  );
}

export async function usageInsights({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await pluginSettings(client, { prices: PRICES });
  const project = run.workspace.split("/").at(-1);
  const data = join(run.state, "data", "usage-insights");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  writeFileSync(join(data, "insights.json"), JSON.stringify(history(Date.now(), project)));
  await installPlugin(client, "usage-insights");
  await sleep(1500);
  writeFileSync(join(run.workspace, "greet.ts"), BEFORE);
  const stop = autoApprove(client);
  await sendMessage(client, "add a farewell please");
  await sendMessage(client, "write the notes please");
  await sendMessage(client, "read the greeting please");
  stop();
  const shot = (name, options) => log(capture(run, join(out, name), { settle: 3, ...options }));

  await pluginCommand(client, "insights", "week");
  const week = await until("today's events in the panel", async () => {
    const text = await panelText(client);
    return /Tool calls/u.test(text) && /fake-model/u.test(text) ? text : undefined;
  });
  const recorded = JSON.parse(readFileSync(join(data, "insights.json"), "utf8"));
  const today = Object.values(recorded.days[keyOf(Date.now())] ?? {})[0];
  check(
    "today's three model requests were counted from the runtime's usage events, with provider and cache fields",
    today?.req["fake-model"]?.n >= 3 &&
      today.req["fake-model"].p === "chat-completions" &&
      today.req["fake-model"].timed >= 1,
  );
  check(
    "the edit, the write and the read were counted by kind, with files and lines",
    today?.tool.edit?.n === 1 &&
      today.tool.write?.n === 1 &&
      today.tool.read?.n === 1 &&
      today.files >= 3 &&
      today.lines >= 3,
  );
  check(
    "the approvals were asked and answered with a wait time",
    today?.approvals.asked >= 2 && today.approvals.waited >= 2,
  );
  check("the model's cost came from the configured price", today?.req["fake-model"]?.usd > 0);
  check(
    "the panel shows the cards and four chart pictures that exist",
    (await images(client)).length === 4 &&
      (await images(client)).every(existsSync) &&
      /Habits/u.test(week),
  );
  shot("usage-insights-1-week-150x44.png", { cols: 150, rows: 44 });

  await choose(client, "span", "all");
  const everything = await until("all time", async () => {
    const text = await panelText(client);
    return /All time/u.test(text) ? requestCount(text) : undefined;
  });
  await choose(client, "model", "v:fake-large");
  const narrowed = await until("one model", async () => {
    const count = requestCount(await panelText(client));
    return count < everything ? count : undefined;
  });
  check(
    "the model filter leaves only that model's requests",
    narrowed > 0 && narrowed < everything,
  );
  await choose(client, "model", "all");

  await viewAction(
    client,
    await until("Export CSV", () => findAction(client, "usage-insights", /^export-csv$/u)),
    { kind: "press" },
  );
  const folder = join(run.workspace, ".sypi", "usage");
  const csv = await until("the CSV file", () =>
    existsSync(folder) ? readdirSync(folder).find((file) => file.endsWith(".csv")) : undefined,
  );
  const rows = readFileSync(join(folder, csv), "utf8").trimEnd().split("\n");
  check(
    "the CSV is a new file in the export folder, one header and equal columns",
    rows[0].startsWith("day,project,kind,name,count") &&
      rows.length > 20 &&
      rows.every((row) => row.split(",").length === rows[0].split(",").length),
  );
  await viewAction(
    client,
    await until("Export JSON", () => findAction(client, "usage-insights", /^export-json$/u)),
    { kind: "press" },
  );
  const json = await until("the JSON file", () =>
    readdirSync(folder).find((file) => file.endsWith(".json")),
  );
  check(
    "the JSON export parses and lists days",
    JSON.parse(readFileSync(join(folder, json), "utf8")).days.length > 10,
  );
  log(`approvals: ${JSON.stringify(client.approvals)}`);

  await choose(client, "span", "month");
  await sleep(1500);
  // The panel scrolls inside a share of the window: the taller sizes show the whole of it.
  /** @type {[string, { cols: number; rows: number }][]} */
  const SIZES = [
    ["150x44", { cols: 150, rows: 44 }],
    ["45x60", { cols: 45, rows: 60 }],
    ["full-150x100", { cols: 150, rows: 100 }],
    ["full-45x150", { cols: 45, rows: 150 }],
  ];
  for (const [name, box] of SIZES) shot(`usage-insights-2-month-dark-${name}.png`, box);
  // The pictures take their colours from a package setting: the host does not tell a package its theme.
  await pluginSettings(client, { theme: "light", prices: PRICES });
  const settings = join(run.home, "config", "settings.toml");
  writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
  await pluginCommand(client, "insights", "month");
  await sleep(1500);
  for (const [name, box] of SIZES) shot(`usage-insights-3-month-paper-${name}.png`, box);
}
