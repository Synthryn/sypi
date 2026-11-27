// ast-search end to end: the model searches a small TypeScript project by structure; the result card
// (matches grouped by file, snippets at their own line numbers) is captured.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  check,
  click,
  connect,
  installPlugin,
  sendMessage,
  sleep,
  transcript,
  useFakeModel,
} from "./lib.mjs";

/** What the scripted model does for each prompt. */
export const scripts = {
  "find the log calls": {
    tool: "code.ast-search",
    args: { pattern: "$LOG.info($$$ARGS)", paths: ["src"] },
  },
};

function writeSample(workspace) {
  mkdirSync(join(workspace, "src/server"), { recursive: true });
  writeFileSync(
    join(workspace, "src/app.ts"),
    [
      'import { logger } from "./logger";',
      "",
      "export function start(port: number): void {",
      '  logger.info("starting", port);',
      "  listen(port);",
      '  logger.info("ready");',
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(workspace, "src/server/routes.ts"),
    [
      "export const routes = {",
      "  health: () => {",
      '    log.info("health probe", { ok: true });',
      "    return 200;",
      "  },",
      "};",
      "",
    ].join("\n"),
  );
}

export async function astSearch({ run, out, model, log }) {
  writeSample(run.workspace);
  const client = await connect(run.state);
  await useFakeModel(client, model.provider);
  await installPlugin(client, "code-intelligence");
  await sleep(1500);
  await sendMessage(client, "find the log calls");
  await sleep(1500);
  log(capture(run, join(out, "ast-search-1.png"), { settle: 3, rows: 50, cellsOnly: true }));
  // The card starts folded; a click on its header opens the grouped matches.
  log(
    capture(run, join(out, "ast-search-2-expanded.png"), {
      settle: 2.5,
      rows: 50,
      cellsOnly: true,
      keys: [click(30, 10)],
    }),
  );
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "code.ast-search found both files",
    tools.some((entry) => /src\/app\.ts/u.test(entry.content) && /routes\.ts/u.test(entry.content)),
  );
}
