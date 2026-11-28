// search-replace end to end on the real runtime: /grep searches the workspace (git-ignored files and
// node_modules left out) and draws matches by file with the hit highlighted, the model searches with
// search.text, and the Replace toggle shows a diff per file that Replace in selected files writes
// through approved edits, leaving a file the person skipped as it was.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

const FILES = {
  ".gitignore": "dist/\n",
  "src/app.ts": "const needle = 1;\nexport function useNeedle() {\n  return needle + 1;\n}\n",
  "src/util.ts": "// a needle in a haystack\nexport const other = 2;\n",
  "docs/notes.md": "Keep this needle as it is.\n",
  "dist/bundle.js": "var needle = 3;\n",
  "node_modules/dep/index.js": "module.exports = 'needle';\n",
};

export const scripts = {
  "search the workspace for needle": {
    steps: [{ tool: "search.text", args: { query: "needle" } }],
    final: "Those are the places.",
  },
};

/** The newest /grep panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "search-replace",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function searchReplace({ run, out, model, log }) {
  const workspace = run.workspace;
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(workspace, path)), { recursive: true });
    writeFileSync(join(workspace, path), text);
  }
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "search-replace");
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
      await until(`the ${pattern} control`, () => findAction(client, "search-replace", pattern)),
      value,
    );

  await pluginCommand(client, "grep", "needle");
  const drawn = await panel(client);
  check(
    "/grep draws a table per file with the match highlighted",
    drawn.includes('"kind":"table"') &&
      drawn.includes("src/app.ts · 3 matches") &&
      drawn.includes("«needle»") &&
      drawn.includes("docs/notes.md"),
  );
  check(
    "git-ignored files and node_modules are left out",
    !drawn.includes("dist/bundle.js") && !drawn.includes("node_modules"),
  );
  shot("search-replace-1-results.png");

  await sendMessage(client, "please search the workspace for needle");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "search.text returned the matching lines and not the ignored ones",
    tools.some(
      (entry) => /src\/app\.ts/u.test(entry.content) && /src\/util\.ts/u.test(entry.content),
    ) && tools.every((entry) => !entry.content.includes("dist/bundle.js")),
  );

  await act(/^toggle:replace$/u, { kind: "press" });
  await act(/^replace$/u, { kind: "input", text: "pin" });
  const preview = await until("the diff preview", async () => {
    const text = await panel(client);
    return text.includes('"kind":"diff"') && text.includes("+const pin = 1;") ? text : undefined;
  });
  check("Replace shows a diff per file", preview.includes("Replace in selected files (3)"));
  shot("search-replace-2-diff.png");

  // Skip the notes file: files are in path order, so docs/notes.md is pick:0.
  await act(/^pick:0$/u, { kind: "press" });
  await act(/^apply$/u, { kind: "press" });
  await until("the files written", () =>
    readFileSync(join(workspace, "src/app.ts"), "utf8").includes("const pin = 1;")
      ? true
      : undefined,
  );
  await until("the second file written", () =>
    readFileSync(join(workspace, "src/util.ts"), "utf8").includes("a pin in a haystack")
      ? true
      : undefined,
  );
  check(
    "Replace in selected files wrote the included files through approved edits",
    readFileSync(join(workspace, "src/app.ts"), "utf8") ===
      "const pin = 1;\nexport function usepin() {\n  return pin + 1;\n}\n",
  );
  check(
    "a skipped file and an ignored file are as they were",
    readFileSync(join(workspace, "docs/notes.md"), "utf8") === FILES["docs/notes.md"] &&
      readFileSync(join(workspace, "dist/bundle.js"), "utf8") === FILES["dist/bundle.js"],
  );
  await until("the panel to report the replacement", async () =>
    (await panel(client)).includes("Replaced 4 matches in 2 files."),
  );
  shot("search-replace-3-replaced.png");
  stop();
}
