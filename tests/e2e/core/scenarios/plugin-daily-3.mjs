// Walkthrough Part 5a, step 22: working on code. Each plugin's commands and agent tools in the scratch project.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sendAndWait } from "./kit.js";
import { scriptsFor, slash, tool, walk } from "./daily-kit.js";

// A 1x1 PNG the fake capture program hands back.
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

/** A fake capture program in `dir` and the screenshot settings that use it alone: no real screen grab. */
function fakeCapture(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "shot.png"), PIXEL);
  const fake = join(dir, "gnome-screenshot");
  writeFileSync(
    fake,
    `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-f" ] && out="$2"; shift; done\n/bin/cp "${join(dir, "shot.png")}" "$out"\n`,
  );
  chmodSync(fake, 0o755);
  return { backend: "gnome-screenshot", path: [dir], systemPath: false };
}

const PDF =
  "%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

/** Files only some steps need: a program to debug, a PDF and an archive to read. */
function extras(dir) {
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "run.js"), "const answer = 42;\nconsole.log(answer);\n");
  writeFileSync(join(dir, "docs", "paper.pdf"), PDF);
  spawnSync("tar", ["-cf", "bundle.tar", "docs/guide.md"], { cwd: dir });
}

export default [
  walk({
    id: "code-intelligence",
    title: "22.1 code.diagnostics and code.definition show their cards",
    plugins: ["code-intelligence"],
    scripts: scriptsFor({
      "code.diagnostics": { file: "src/index.ts" },
      "code.definition": { file: "src/index.ts", position: 13 },
    }),
    steps: [
      tool("code.diagnostics", /Check diagnostics/u, { failOk: true, once: true }),
      tool("code.definition", /Find definition/u, { failOk: true, once: true }),
    ],
  }),
  walk({
    id: "code-tour",
    title: "22.2 /tour-code lists tours; code_tour_write shows its card and the tour is listed",
    plugins: ["code-tour"],
    scripts: scriptsFor({
      code_tour_write: {
        title: "Intro",
        steps: [{ file: "src/index.ts", line: 1, title: "The answer", note: "Where it starts." }],
      },
    }),
    steps: [
      slash("/tour-code", /Record a step/u),
      tool("code_tour_write", /Write code tour/u),
      slash("/tour-code", /Intro/u),
    ],
  }),
  walk({
    id: "auto-format",
    title: "22.3 /format reports the files it looked at; format.run shows its card",
    plugins: ["auto-format"],
    scripts: scriptsFor({ "format.run": { paths: ["src/index.ts"] } }),
    steps: [slash("/format", /Auto-format/u), tool("format.run", /Format files/u)],
  }),
  walk({
    id: "test-runner",
    title: "22.4 /tests offers Run all tests; tests.run shows its card",
    plugins: ["test-runner"],
    scripts: scriptsFor({ "tests.run": { framework: "node" } }),
    steps: [slash("/tests", /Run all tests/u), tool("tests.run", /Run tests/u, { failOk: true })],
  }),
  walk({
    id: "coverage",
    title:
      "22.5 /coverage shows totals and files; coverage.report and coverage.uncovered show cards",
    plugins: ["coverage"],
    scripts: scriptsFor({
      "coverage.report": {},
      "coverage.uncovered": { file: "src/index.ts" },
    }),
    steps: [
      slash("/coverage", /Totals/u),
      tool("coverage.report", /Coverage report/u),
      tool("coverage.uncovered", /Uncovered lines/u),
    ],
  }),
  walk({
    id: "task-runner",
    title: "22.6 /tasks lists package.json and make tasks; tasks.list and tasks.run show cards",
    plugins: ["task-runner"],
    scripts: scriptsFor({ "tasks.list": {}, "tasks.run": { name: "build" } }),
    steps: [
      slash("/tasks", /Search tasks/u),
      tool("tasks.list", /List tasks/u),
      tool("tasks.run", /Run task/u),
    ],
  }),
  walk({
    id: "debugger",
    title: "22.7 /debug shows the idle session; debug.breakpoints and debug.launch show cards",
    plugins: ["debugger"],
    setup: extras,
    scripts: scriptsFor({
      "debug.breakpoints": { action: "set", file: "run.js", line: 2 },
      "debug.launch": { adapter: "node", program: "run.js", stopOnEntry: true },
    }),
    steps: [
      slash("/debug", /Nothing is being debugged|Stopped \(entry\)/u),
      tool("debug.breakpoints", /Breakpoints/u),
      tool("debug.launch", /Launch under debugger/u, { once: true }),
    ],
  }),
  walk({
    id: "merge-conflicts",
    title:
      "22.8 /conflicts says there is nothing to resolve; conflicts_list and conflicts_show show cards",
    plugins: ["merge-conflicts"],
    scripts: scriptsFor({ conflicts_list: {}, conflicts_show: { path: "README.md" } }),
    steps: [
      slash("/conflicts", /No conflicts/u),
      tool("conflicts_list", /List conflicts/u),
      tool("conflicts_show", /Show conflict/u, { failOk: true, once: true }),
    ],
  }),
  walk({
    id: "git",
    title: "22.9 /commit and /commit-split work on the changes; git.status and git.diff show cards",
    plugins: ["git"],
    scripts: scriptsFor({ "git.status": {}, "git.diff": {} }),
    steps: [
      slash("/commit", /Nothing is staged/u),
      slash("/commit-split", /No usable split|Commit/u, { settle: 2500 }),
      tool("git.status", /Show status/u),
      tool("git.diff", /Show diff/u),
    ],
  }),
  walk({
    id: "git-graph",
    title: "22.10 /graph draws the history; git.graph and git.graph.apply show cards",
    plugins: ["git-graph"],
    scripts: scriptsFor({
      "git.graph": {},
      "git.graph.apply": { action: "checkout", commit: "main" },
    }),
    steps: [
      slash("/graph", /Commit graph/u, { settle: 2500 }),
      tool("git.graph", /Commit graph/u),
      tool("git.graph.apply", /Change the repository/u, { once: true }),
    ],
  }),
  walk({
    id: "notebook",
    title: "22.11 notebook.read and notebook.edit show their cards",
    plugins: ["notebook"],
    scripts: scriptsFor({
      "notebook.read": { path: "a.ipynb" },
      "notebook.edit": {
        path: "a.ipynb",
        action: "replace",
        index: 0,
        newText: "print(2)\n",
        expectedRevision: "stale",
      },
    }),
    steps: [
      tool("notebook.read", /Read notebook/u),
      tool("notebook.edit", /Edit notebook cell/u, { failOk: true, once: true }),
    ],
  }),
  walk({
    id: "reader-formats",
    title: "22.12 pdf.read and archive.list show their cards",
    plugins: ["reader-formats"],
    setup: extras,
    scripts: scriptsFor({
      "pdf.read": { path: "docs/paper.pdf" },
      "archive.list": { path: "bundle.tar" },
    }),
    steps: [
      tool("archive.list", /List archive/u),
      tool("pdf.read", /Read PDF/u, { failOk: true, once: true }),
    ],
  }),
  walk({
    id: "screenshot",
    title:
      "22.14 /shot and /shot-region use a fake capture program; screenshot.capture shows its card",
    plugins: ["screenshot"],
    pluginSettings: (root) => ({ screenshot: fakeCapture(join(root, "capture")) }),
    scripts: scriptsFor({ "screenshot.capture": { mode: "screen" } }),
    steps: [
      slash("/shot", /Capture/u),
      slash("/shot-region", /Capture/u),
      tool("screenshot.capture", /shot-\d+-\d+-\d+\.png/u),
    ],
  }),
  walk({
    id: "export",
    title: "22.13 /export offers the formats once the session has a message",
    plugins: ["export"],
    steps: [
      async (app, ctx) => {
        if (ctx.first) await sendAndWait(app, "Say hello");
      },
      slash("/export", /Markdown|HTML/u),
    ],
  }),
];
