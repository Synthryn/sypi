import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  TAGS_URL,
  UPGRADE_COMMAND,
  compareVersions,
  newestTag,
  releaseUrl,
  tagNames,
} from "../features/update/decide.ts";
import { processIo, type Io } from "./shared-io.ts";
import { version } from "../../../../packages/runtime/src/package-version.ts";

const CHECKOUT = fileURLToPath(new URL("../../../../", import.meta.url));

export interface UpdateDeps {
  readonly fetch?: typeof fetch;
  readonly installed?: string;
  /** Runs the upgrade command in the checkout; returns its exit code. */
  readonly upgrade?: () => Promise<number>;
}

const upgradeInCheckout = (): Promise<number> =>
  new Promise((done) => {
    const child = spawn(UPGRADE_COMMAND, { cwd: CHECKOUT, shell: true, stdio: "inherit" });
    child.on("close", (code) => done(code ?? 1));
    child.on("error", () => done(1));
  });

/**
 * `sypi --update [--check]`: looks at the release tags and, when a newer one exists, shows the
 * upgrade command. It runs it only after a typed yes on a terminal; `--check` and a pipe never do.
 */
export async function run(
  args: readonly string[],
  io: Io = processIo(),
  deps: UpdateDeps = {},
): Promise<number> {
  const check = args.includes("--check");
  if (args.some((arg) => arg !== "--check")) {
    io.err("usage: sypi --update [--check]\n");
    return 2;
  }
  const installed = deps.installed ?? version();
  let newest: string | undefined;
  try {
    const response = await (deps.fetch ?? fetch)(TAGS_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`release server answered ${response.status}`);
    newest = newestTag(tagNames(await response.json()), "stable");
  } catch (error) {
    io.err(`sypi: could not look for a new version: ${(error as Error).message}\n`);
    return 1;
  }
  if (newest === undefined || compareVersions(newest, installed) !== 1) {
    io.out(`SyPi ${installed} is up to date.\n`);
    return 0;
  }
  io.out(`${newest} is available (you have ${installed}). ${releaseUrl(newest)}\n`);
  io.out(`Upgrade command, run in ${CHECKOUT}:\n  ${UPGRADE_COMMAND}\n`);
  if (check || !io.interactive) return 0;
  const answer = await io.ask("Run it now? [y/N] ");
  if (!/^y(es)?$/iu.test(answer.trim())) return 0;
  return (deps.upgrade ?? upgradeInCheckout)();
}
