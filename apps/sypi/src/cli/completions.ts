import { createInterface } from "node:readline/promises";
import { SHELLS } from "./table.ts";
import { reportUsage, UsageError, USAGE_EXIT } from "./usage.ts";
import { bash } from "./completions/bash.ts";
import { fish } from "./completions/fish.ts";
import { install } from "./completions/install.ts";
import { zsh } from "./completions/zsh.ts";

type Shell = (typeof SHELLS)[number];

const GENERATORS: Readonly<Record<Shell, () => string>> = { bash, zsh, fish };

/** The completion script for `shell`, generated from the command-line table. */
export const generate = (shell: Shell): string => GENERATORS[shell]();

const USAGE = "usage: sypi --completions bash|zsh|fish [--install [--yes]]";

async function ask(question: string): Promise<string> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await lines.question(question);
  } finally {
    lines.close();
  }
}

export async function run(args: readonly string[]): Promise<number> {
  const shell = SHELLS.find((candidate) => candidate === args[0]);
  const rest = args.slice(1);
  const installing = rest.includes("--install");
  const yes = rest.includes("--yes");
  if (
    shell === undefined ||
    rest.some((arg) => arg !== "--install" && arg !== "--yes") ||
    (yes && !installing)
  ) {
    reportUsage(new UsageError(USAGE));
    return USAGE_EXIT;
  }
  if (!installing) {
    process.stdout.write(generate(shell));
    return 0;
  }
  return install(shell, generate(shell), {
    env: process.env,
    yes,
    interactive: process.stdin.isTTY,
    ask,
    out: (line) => process.stdout.write(`${line}\n`),
  });
}
