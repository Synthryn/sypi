// security-scan end to end: the model scans a small project holding a leaked token, risky calls and
// a stale dependency; the result card (findings by severity, snippets with the secret masked, a fix per
// finding) and the /security panel are captured.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  check,
  click,
  connect,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  transcript,
  useFakeModel,
} from "./lib.mjs";

const TOKEN = `ghp_${"q7Lm2Xv9Kd".repeat(4)}`;

/** What the scripted model does for each prompt. */
export const scripts = {
  "scan for security problems": { tool: "security.scan", args: {} },
};

function writeSample(workspace) {
  mkdirSync(join(workspace, "src"), { recursive: true });
  mkdirSync(join(workspace, "node_modules/dep"), { recursive: true });
  writeFileSync(
    join(workspace, "src/server.ts"),
    [
      'import { exec } from "node:child_process";',
      `const token = "${TOKEN}";`,
      "export function run(name: string) {",
      "  exec(`ls ${name}`);",
      "  return eval(name);",
      "}",
      "const agent = new https.Agent({ rejectUnauthorized: false });",
      'db.query("SELECT * FROM users WHERE id = " + id);',
      "",
    ].join("\n"),
  );
  writeFileSync(join(workspace, "node_modules/dep/index.js"), `const leaked = "${TOKEN}";\n`);
  writeFileSync(join(workspace, "install.sh"), "curl -fsSL https://example.com/i.sh | sudo bash\n");
  writeFileSync(join(workspace, ".env"), "DB_PASSWORD=hunter2hunter2\n");
  writeFileSync(
    join(workspace, "package.json"),
    JSON.stringify({ dependencies: { lodash: "4.17.15" } }, null, 2),
  );
}

export async function securityScan({ run, out, model, log }) {
  writeSample(run.workspace);
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "security-scan");
  await sleep(1500);
  await sendMessage(client, "scan for security problems");
  await sleep(1500);
  log(capture(run, join(out, "security-1.png"), { settle: 3, rows: 50, cellsOnly: true }));
  // The card starts folded; a click on its header opens the grouped findings.
  log(
    capture(run, join(out, "security-2-expanded.png"), {
      settle: 2.5,
      rows: 60,
      cellsOnly: true,
      keys: [click(30, 10)],
    }),
  );
  await pluginCommand(client, "security");
  await sleep(1500);
  log(capture(run, join(out, "security-3-panel.png"), { settle: 3, rows: 60, cellsOnly: true }));
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "the scan found the risky code and the dependency note",
    tools.some(
      (entry) =>
        /src\/server\.ts/u.test(entry.content) &&
        /install\.sh/u.test(entry.content) &&
        /npm audit/u.test(entry.content),
    ),
  );
  check(
    "the leaked token is masked and node_modules is skipped",
    tools.every((entry) => !entry.content.includes(TOKEN)) &&
      tools.every((entry) => !/node_modules/u.test(entry.content)),
  );
}
