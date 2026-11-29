// data-explorer end to end on the real runtime: /data opens a CSV as a typed table, a filter and a sort
// narrow it, the Columns view shows per-column statistics, the model queries the file with data.query,
// Export CSV writes the filtered rows through an approved write, and a JSON file opens as a tree with a
// path query.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const REGIONS = ["north", "south", "east", "west"];
const SALES = [
  "id,region,product,amount,sold_on,paid",
  ...Array.from({ length: 40 }, (_, i) => {
    const amount = (50 + ((i * 37) % 400) + (i % 3) * 0.5).toFixed(2);
    const paid = i % 5 === 0 ? "" : i % 2 === 0 ? "true" : "false";
    return `${i + 1},${REGIONS[i % 4]},widget-${i % 6},${amount},2024-0${1 + (i % 9)}-1${i % 9},${paid}`;
  }),
  "",
].join("\n");
const CONFIG = JSON.stringify({
  service: "billing",
  limits: { rate: 100, burst: 20 },
  regions: [
    { name: "north", replicas: 3 },
    { name: "south", replicas: 2 },
  ],
});

export const scripts = {
  "query the north sales": {
    steps: [
      {
        tool: "data.query",
        args: {
          file: "data/sales.csv",
          filter: "region = north and amount > 200",
          sort: "amount desc",
          limit: 3,
        },
      },
    ],
    final: "Those are the biggest northern sales.",
  },
};

/** The newest /data panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "data-explorer",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function dataExplorer({ run, out, model, log }) {
  const workspace = run.workspace;
  mkdirSync(join(workspace, "data"), { recursive: true });
  writeFileSync(join(workspace, "data/sales.csv"), SALES);
  writeFileSync(join(workspace, "data/config.json"), CONFIG);
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "data-explorer");
  await sleep(1500);
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 3,
        rows: 50,
        cellsOnly: true,
        timeout: 20,
        ...options,
      }),
    );
  const stop = autoApprove(client);
  const act = async (pattern, value) =>
    viewAction(
      client,
      await until(`the ${pattern} control`, () => findAction(client, "data-explorer", pattern)),
      value,
    );

  await pluginCommand(client, "data", "data/sales.csv");
  const first = await panel(client);
  check(
    "/data draws the CSV as a table with typed headers",
    first.includes('"kind":"table"') &&
      first.includes("amount · number") &&
      first.includes("sold_on · date") &&
      first.includes("Rows 1-20 of 40"),
  );
  shot("data-explorer-1-table.png");

  await act(/^filter$/u, { kind: "input", text: "region = north and amount > 200" });
  const filtered = await until("the filtered rows", async () => {
    const text = await panel(client);
    return text.includes("Rows 1-") && !text.includes("Rows 1-20 of 40") ? text : undefined;
  });
  check(
    "the filter narrows the table to northern sales",
    !filtered.includes('"south"') && filtered.includes('"north"'),
  );
  await act(/^sort$/u, { kind: "choice", optionId: "3" });
  await until(
    "the sorted rows",
    async () =>
      (await panel(client)).includes('"descending"') ||
      (await panel(client)).includes('"ascending"'),
  );
  shot("data-explorer-2-filtered.png");

  await act(/^view$/u, { kind: "choice", optionId: "columns" });
  const stats = await until("the column statistics", async () => {
    const text = await panel(client);
    return text.includes('"label":"Distinct"') ? text : undefined;
  });
  check(
    "Columns shows type, nulls and distinct counts",
    stats.includes('"label":"Nulls"') && stats.includes("paid"),
  );
  shot("data-explorer-3-columns.png");

  await sendMessage(client, "please query the north sales");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const queried = tools.find((entry) => entry.tool === "data-explorer.data.query");
  check(
    "data.query returned the northern rows, biggest first",
    queried !== undefined &&
      queried.content.indexOf("435.00") < queried.content.indexOf("391.00") &&
      !queried.content.includes("south"),
  );

  await act(/^view$/u, { kind: "choice", optionId: "table" });
  await act(/^export:csv$/u, { kind: "press" });
  await until("the export written", () => {
    try {
      return readFileSync(join(workspace, "data/sales.filtered.csv"), "utf8");
    } catch {
      return undefined;
    }
  });
  const exported = readFileSync(join(workspace, "data/sales.filtered.csv"), "utf8")
    .trim()
    .split("\n");
  check(
    "Export CSV wrote only the filtered rows with the header, through an approved write",
    exported[0] === "id,region,product,amount,sold_on,paid" &&
      exported.length > 1 &&
      exported.slice(1).every((line) => line.includes(",north,")),
  );
  await until("the panel to report the export", async () =>
    (await panel(client)).includes("Exported"),
  );
  shot("data-explorer-4-exported.png");

  await pluginCommand(client, "data", "data/config.json");
  const tree = await until("the JSON tree", async () => {
    const text = await panel(client);
    return text.includes("$ · object") ? text : undefined;
  });
  check("a JSON object opens as a tree", tree.includes('"limits"') && tree.includes("billing"));
  await act(/^tquery$/u, { kind: "input", text: "$.regions[*].replicas" });
  const found = await until("the path query", async () => {
    const text = await panel(client);
    return text.includes("$.regions[1].replicas") ? text : undefined;
  });
  check("a path query lists the matches with their paths", found.includes("$.regions[0].replicas"));
  shot("data-explorer-5-tree.png");
  stop();
}
