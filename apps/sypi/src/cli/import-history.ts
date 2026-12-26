import { resolve } from "node:path";
import { runHistoryImportCommand } from "../../../../packages/runtime/src/migration/history/cli.ts";
import { defaultStateDirectory } from "../runtime/open.ts";
import { processIo, splitFlags, WHERE_FLAGS, type Io } from "./shared-io.ts";

const USAGE = `usage: sypi --import-history [--profile <id>] <product> <session-file>
Also: --config-file <file>, --workspace <dir>, --state-directory <dir>
`;

/** `sypi --import-history`: copies one session of another tool into SyPi's read-only history. */
export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, ["--state-directory", "--profile", ...WHERE_FLAGS], []);
  if (typeof parsed === "string" || parsed.positional.length !== 2) {
    io.err(
      `sypi --import-history: ${typeof parsed === "string" ? parsed : "needs a product and a session file"}\n${USAGE}`,
    );
    return 2;
  }
  const [product, file] = parsed.positional as [string, string];
  const profile = parsed.values.get("--profile");
  const state = parsed.values.get("--state-directory") ?? defaultStateDirectory(io.env);
  return runHistoryImportCommand(
    [
      "--state-directory",
      resolve(io.cwd, state),
      ...(profile === undefined ? [] : ["--profile", profile]),
      product,
      resolve(io.cwd, file),
    ],
    (line) => io.out(`${line}\n`),
  );
}
