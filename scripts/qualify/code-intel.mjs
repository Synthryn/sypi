// code-intel end to end: the model asks the language service for diagnostics, references, symbols and a
// rename over a small TypeScript project; each result is captured as the card the client draws
// (table with severity chips, matches at their lines, symbol tree, diff proposal).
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

const SOURCE = [
  "export class Server {",
  "  port = 8080;",
  "  start(): void {",
  "    this.listen(this.port);",
  "  }",
  "  listen(port: number): void {}",
  "}",
  "",
  "export function boot(server: Server): number {",
  "  server.start();",
  '  return server.port + "!";',
  "}",
  "",
].join("\n");
const AT = SOURCE.indexOf("start()");

/** What the scripted model does for each prompt. */
export const scripts = {
  "check the types": { tool: "code.diagnostics", args: { file: "src/server.ts" } },
  "who calls start": { tool: "code.references", args: { file: "src/server.ts", position: AT } },
  "list the symbols": { tool: "code.symbols", args: { query: "s" } },
  "rename start": {
    tool: "code.rename",
    args: { file: "src/server.ts", position: AT, name: "run" },
  },
};

export async function codeIntel({ run, out, model, log }) {
  mkdirSync(join(run.workspace, "src"), { recursive: true });
  writeFileSync(join(run.workspace, "src/server.ts"), SOURCE);
  writeFileSync(
    join(run.workspace, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }),
  );
  const client = await connect(run.state);
  await useFakeModel(client, model.provider);
  await installPlugin(client, "code-intelligence");
  await sleep(1500);
  for (const prompt of Object.keys(scripts)) {
    await sendMessage(client, prompt);
    await sleep(2500);
  }
  log(capture(run, join(out, "code-intel-1.png"), { settle: 3, rows: 60, cellsOnly: true }));
  // Each card starts folded; a click on its header opens it. One capture per card, so an opened card
  // never shifts the headers still to click.
  const headers = { diagnostics: 10, references: 27, symbols: 44, rename: 61 };
  for (const [name, row] of Object.entries(headers)) {
    log(
      capture(run, join(out, `code-intel-${name}.png`), {
        settle: 3,
        rows: 90,
        cellsOnly: true,
        keys: [click(30, row)],
      }),
    );
  }
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const said = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check("code.diagnostics reported the type error", said(/TS2322/u));
  check("code.references listed the call", said(/server\.start/u));
  check("code.symbols found the class", said(/Server/u));
  check("code.rename proposed a diff", said(/@@ -/u));
}
