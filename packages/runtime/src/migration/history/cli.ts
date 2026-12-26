import { join, resolve } from "node:path";
import { HISTORY_PRODUCTS, importHistory } from "./import.ts";
import type { HistoryProduct } from "./model.ts";
import { ImportedHistoryStore } from "./store.ts";

const USAGE = `Usage: sypi --import-history [--state-directory <dir>] [--profile <id>] <product> <session-file>
Products: ${HISTORY_PRODUCTS.join(", ")}
Copies one session into a new, read-only imported-history namespace. The source is only read;
no tool, hook, agent or package is run or installed.`;

/** Returns the process exit code; `write` receives human-readable report lines. */
export async function runHistoryImportCommand(
  args: readonly string[],
  write: (line: string) => void,
): Promise<number> {
  let stateDirectory: string | undefined;
  let profileId: string | undefined;
  const positional: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    if (arg === "--state-directory" && stateDirectory === undefined) stateDirectory = args[++index];
    else if (arg === "--profile" && profileId === undefined) profileId = args[++index];
    else if (arg.startsWith("--")) {
      write(USAGE);
      return 2;
    } else positional.push(arg);
  }
  const [product, path, ...rest] = positional;
  if (
    !stateDirectory ||
    !product ||
    !path ||
    rest.length > 0 ||
    !HISTORY_PRODUCTS.includes(product as HistoryProduct)
  ) {
    write(USAGE);
    return 2;
  }
  try {
    const outcome = await importHistory({
      product: product as HistoryProduct,
      path: resolve(path),
      ...(profileId === undefined ? {} : { profileId }),
      store: new ImportedHistoryStore(join(resolve(stateDirectory), "imported-history")),
    });
    const { provenance } = outcome;
    write(
      `${outcome.status === "imported" ? "Imported" : "Already imported"} as ${provenance.namespace}`,
    );
    write(
      `Format: ${provenance.format.name} ${provenance.format.version ?? "(no version recorded)"} [${provenance.format.certainty}]`,
    );
    write(JSON.stringify(provenance.counts));
    for (const diagnostic of provenance.diagnostics)
      write(`note ${diagnostic.code}: ${diagnostic.message}`);
    for (const reference of provenance.executables)
      write(
        `executable ${reference.kind} "${reference.name}" x${reference.occurrences}: ${reference.proposal}`,
      );
    return 0;
  } catch (error) {
    write(`Import failed: ${error instanceof Error ? error.message : "unknown error"}`);
    return 1;
  }
}
