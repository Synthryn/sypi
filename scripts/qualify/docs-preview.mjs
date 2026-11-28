// docs-preview end to end on the real runtime: /reader README.md draws the document as panel nodes (a
// heading, numbered links, a table, a code block and the workspace's picture), a relative link opens the
// other document at its heading and Back returns, /reader check lists the five broken links (missing file,
// wrong anchor, wrong case, missing picture, path outside the workspace) with a button that hands the fix
// to the agent, and the model reads the same check through the read-only docs.check tool.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const FILES = {
  "README.md": [
    "# Demo project",
    "",
    "Welcome to the **demo**. See the [guide](docs/guide.md) and the [install section](docs/guide.md#install).",
    "",
    "- first item with [api](docs/api.md)",
    "- [x] done task",
    "",
    "| Name | Value |",
    "| ---- | ----: |",
    "| a | 1 |",
    "",
    "```ts",
    "const x = 1;",
    "```",
    "",
    "Visit [the site](https://example.com/page) or [missing](docs/nope.md).",
    "",
    "![Logo](docs/img/logo.png)",
    "",
  ].join("\n"),
  "docs/guide.md": [
    "# Guide",
    "",
    "## Install",
    "",
    "See [usage](#usage) and [nothing](#nowhere).",
    "",
    "## Usage",
    "",
    "Wrong case: [api](Api.md). Picture: ![x](img/missing.png). Outside: [o](../../outside.md).",
    "",
  ].join("\n"),
  "docs/api.md": "# API\n\nSee [guide](guide.md#install).\n",
  "docs/img/logo.png": PNG,
};

export const scripts = {
  "check the doc links": {
    steps: [{ tool: "docs.check", args: {} }],
    final: "Five links are broken.",
  },
};

/** The newest /reader panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "docs",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function docsPreview({ run, out, model, log }) {
  for (const [path, body] of Object.entries(FILES)) {
    mkdirSync(dirname(join(run.workspace, path)), { recursive: true });
    writeFileSync(join(run.workspace, path), body);
  }
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "docs-preview");
  await sleep(1500);
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 3,
        rows: 60,
        cellsOnly: true,
        timeout: 20,
        ...options,
      }),
    );
  const stop = autoApprove(client);

  await pluginCommand(client, "reader", "README.md");
  let text = await panel(client);
  check(
    "/reader README.md draws a heading, numbered links, a table, a code block and the picture",
    text.includes("◆ Demo project") &&
      text.includes("See the guide [1] and the install section [2]") &&
      text.includes('"kind":"table"') &&
      text.includes('"kind":"code"') &&
      text.includes('"path":"docs/img/logo.png"'),
  );
  shot("docs-preview-1-reader.png");

  await viewAction(
    client,
    await until("the links choice", () => findAction(client, "docs", /^links$/u)),
    { kind: "choice", optionId: "link:2" },
  );
  await until("the guide", async () => (await panel(client)).includes('"label":"docs/guide.md"'));
  check(
    "a relative link opened the guide at its Install heading",
    (await panel(client)).includes("◇ Install"),
  );
  await viewAction(client, await until("Back", () => findAction(client, "docs", /^back$/u)), {
    kind: "press",
  });
  await until("the readme again", async () =>
    (await panel(client)).includes('"label":"README.md"'),
  );

  await pluginCommand(client, "reader", "check");
  text = await panel(client);
  check(
    "/reader check counts five broken links and names each problem",
    text.includes("5 broken") &&
      text.includes("docs/nope.md not found") &&
      text.includes('no heading or id \\"nowhere\\"') &&
      text.includes("the case differs") &&
      text.includes("image not found") &&
      text.includes("points outside the workspace"),
  );
  check(
    "a button hands the fix to the agent",
    (await findAction(client, "docs", /^client:insert:payload:fix$/u)) !== undefined,
  );
  shot("docs-preview-2-check.png");

  await sendMessage(client, "please check the doc links");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "docs.check returned the five broken links to the model",
    tools.some((entry) => /"broken":\s*5/u.test(entry.content) && /nope\.md/u.test(entry.content)),
  );
  stop();
}
