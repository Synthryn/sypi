import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  DIST_TAGS_URL,
  compareVersions,
  distTag,
  releaseUrl,
  taggedVersion,
  upgradeCommand,
} from "../features/update/decide.ts";
import { openSettings, processIo, type Io } from "./shared-io.ts";
import { NETWORK_PROXY_SETTINGS } from "../config/domains/network-proxy.ts";
import { installNetworkProxy } from "../../../../packages/runtime/src/network-proxy.ts";
import { version } from "../../../../packages/runtime/src/package-version.ts";

const CHECKOUT = fileURLToPath(new URL("../../../../", import.meta.url));

export interface UpdateDeps {
  readonly fetch?: typeof fetch;
  readonly installed?: string;
  /** Runs the upgrade command; returns its exit code. */
  readonly upgrade?: () => Promise<number>;
}

const runUpgrade = (command: string, cwd: string): Promise<number> =>
  new Promise((done) => {
    const child = spawn(command, { cwd, shell: true, stdio: "inherit" });
    child.on("close", (code) => done(code ?? 1));
    child.on("error", () => done(1));
  });

/**
 * `sypi --update [--check]`: looks at the npm dist-tags and, when a newer one exists, shows the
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
  const tag = distTag(installed);
  let newest: string | undefined;
  try {
    if (deps.fetch === undefined)
      installNetworkProxy(openSettings(io).get(NETWORK_PROXY_SETTINGS[0]));
    const response = await (deps.fetch ?? fetch)(DIST_TAGS_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`the npm registry answered ${response.status}`);
    newest = taggedVersion(await response.json(), tag);
  } catch (error) {
    io.err(`sypi: could not look for a new version: ${(error as Error).message}\n`);
    return 1;
  }
  if (newest === undefined || compareVersions(newest, installed) !== 1) {
    io.out(`SyPi ${installed} is up to date.\n`);
    return 0;
  }
  io.out(`${newest} is available (you have ${installed}). ${releaseUrl(newest)}\n`);
  const { command, checkout } = upgradeCommand(tag);
  // How this copy was installed is not clear: the release page above says what to do.
  if (command === undefined) return 0;
  io.out(`Upgrade command${checkout ? `, run in ${CHECKOUT}` : ""}:\n  ${command}\n`);
  if (check || !io.interactive) return 0;
  const answer = await io.ask("Run it now? [y/N] ");
  if (!/^y(es)?$/iu.test(answer.trim())) return 0;
  // A package manager replaces the folder this runs from, so it starts somewhere else.
  return deps.upgrade ? deps.upgrade() : runUpgrade(command, checkout ? CHECKOUT : homedir());
}
