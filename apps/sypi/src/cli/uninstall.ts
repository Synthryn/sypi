import { existsSync, realpathSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  reapStaleSessions,
  sessionRegistryDirectory,
} from "../../../../packages/runtime/src/commands/session-registry.ts";
import {
  resolveSecretStorage,
  type SecretBackend,
} from "../../../../packages/runtime/src/providers/_shared/secret-backends.ts";
import { ovnfs } from "../../../../packages/runtime/src/sessions/child-cow.ts";
import {
  acquirePrivateFileLock,
  PrivateFileBusyError,
  type PrivateFileLease,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import { sypiHome } from "../config/home.ts";
import { subagentsOvnfsPath } from "../config/domains/subagent-delegation.ts";
import { subagentsBranchPrefix, subagentsWorktreeBase } from "../config/domains/subagent-work.ts";
import { retireIdle, runtimeAlive, waitForRuntimeExit } from "../runtime/attach.ts";
import {
  openSettings,
  processIo,
  splitFlags,
  WHERE_FLAGS,
  whereFrom,
  type Io,
} from "./shared-io.ts";
import { git, inventory, knownWorkspaces, refusal, size, type Plan } from "./uninstall-plan.ts";

const CHECKOUT = fileURLToPath(new URL("../../../../", import.meta.url)).replace(/\/$/u, "");
const WORD = "uninstall";
const USAGE = `usage: sypi --uninstall [--apply [--confirm uninstall]] [--include-workspaces]
Also: --config-file <file>, --workspace <dir>, --state-directory <dir>
`;

/** Stops the runtime of one state directory; tests replace it. */
export interface RuntimeControl {
  alive(state: string): boolean;
  /** Asks it to quit; the reason when it is busy and stays. */
  retire(state: string): Promise<string | undefined>;
  waitForExit(state: string): Promise<void>;
}

export interface UninstallDeps {
  readonly keychain?: () => SecretBackend | undefined;
  readonly runtime?: RuntimeControl;
  readonly tmp?: string;
  readonly checkout?: string;
  /** Runs ovnfs with these arguments and returns its output. */
  readonly ovnfs?: (args: readonly string[]) => Promise<string>;
}

/** ovnfs's state folder, unless its config file moves it (then checkouts go unlisted). */
const ovnfsState = (env: NodeJS.ProcessEnv, userHome: string): string =>
  env["OVNFS_STATE"] || join(userHome, ".local", "state", "ovnfs");

/** Whether ovnfs's daemon answers: any ovnfs command would start a stopped one and mount its checkout folder. */
function ovnfsRunning(state: string): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect(join(state, "admin.sock"));
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });
}

const processRuntime: RuntimeControl = {
  alive: runtimeAlive,
  retire: (state) =>
    retireIdle({
      socketPath: resolve(state, "runtime.sock"),
      userCredentialPath: resolve(state, "runtime-user.token"),
    }),
  waitForExit: (state) => waitForRuntimeExit(state, 10_000),
};

const physical = (path: string): string => (existsSync(path) ? realpathSync(path) : resolve(path));

const shellQuote = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** `sypi-*` checkouts ovnfs made for agents: listed, never removed (the user's tool owns them). */
function cowCheckouts(listing: string | undefined): { name: string; path: string }[] {
  if (listing === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(listing);
    const rows =
      parsed !== null &&
      typeof parsed === "object" &&
      "checkouts" in parsed &&
      Array.isArray(parsed.checkouts)
        ? (parsed.checkouts as unknown[])
        : [];
    return rows.flatMap((row) =>
      row !== null &&
      typeof row === "object" &&
      "name" in row &&
      "path" in row &&
      typeof row.name === "string" &&
      typeof row.path === "string" &&
      row.name.startsWith("sypi-")
        ? [{ name: row.name, path: row.path }]
        : [],
    );
  } catch {
    return [];
  }
}

function describe(
  plan: Plan,
  keys: number,
  cows: readonly { name: string; path: string }[] | "stopped",
  checkout: string,
  apply: boolean,
): string {
  const lines = [
    "This deletes all SyPi sessions, history, profiles, memory, plugins and saved keys on this machine. It can't be undone.",
    "",
    apply ? "Deleting:" : "Would delete:",
    ...plan.remove.map((item) => `  ${size(item.bytes).padStart(9)}  ${item.what}  ${item.path}`),
    ...plan.worktrees
      .filter((worktree) => !worktree.changed)
      .map((worktree) => `  git worktree  ${worktree.path}  (branch ${worktree.branch})`),
    ...(keys > 0
      ? [`  keychain  ${keys} saved key${keys === 1 ? "" : "s"} (sypi-credentials)`]
      : []),
  ];
  if (lines.length === 3) lines.push("  nothing");
  const left = [
    ...plan.worktrees
      .filter((worktree) => worktree.changed)
      .map(
        (worktree) => `  changed git worktree, kept  ${worktree.path}  (branch ${worktree.branch})`,
      ),
    ...plan.workspaces.map(
      (item) => `  workspace files  ${item.path}  (add --include-workspaces to delete)`,
    ),
    ...(cows === "stopped"
      ? ["  ovnfs checkouts  not listed while ovnfs is stopped  (ovnfs ls lists them)"]
      : cows.map((cow) => `  ovnfs checkout  ${cow.path}  (ovnfs rm ${cow.name})`)),
    ...(plan.zshLine === undefined
      ? []
      : [`  ~/.zshrc line ${plan.zshLine}: fpath=(~/.zfunc $fpath)  (remove it yourself)`]),
  ];
  if (left.length > 0) lines.push("", "Left in place:", ...left);
  lines.push(
    "",
    `The SyPi program stays. To remove it too: rm -rf ${shellQuote(checkout)}`,
    "Other SyPi homes are not recorded. If you used SYPI_HOME=<dir> or --state-directory, run this again with it.",
  );
  if (!apply)
    lines.push("Nothing was deleted. Run sypi --uninstall --apply to delete the items above.");
  return `${lines.join("\n")}\n`;
}

interface Settings {
  worktreeBase: string;
  branchPrefix: string;
  ovnfsPath: string;
}

/** The worktree settings, read before anything is deleted; defaults when settings cannot be read. */
function readSettings(io: Io, values: ReadonlyMap<string, string>): Settings {
  try {
    const settings = openSettings(io, whereFrom(values));
    try {
      return {
        worktreeBase: settings.get(subagentsWorktreeBase),
        branchPrefix: settings.get(subagentsBranchPrefix),
        ovnfsPath: settings.get(subagentsOvnfsPath),
      };
    } finally {
      settings.close();
    }
  } catch {
    return { worktreeBase: "", branchPrefix: "sypi/child-", ovnfsPath: "" };
  }
}

/** Stops each runtime and holds its launch lease; a busy or stuck one means nothing is deleted. */
async function stopRuntimes(
  states: readonly string[],
  runtime: RuntimeControl,
  leases: PrivateFileLease[],
): Promise<string | undefined> {
  for (const state of states) {
    if (!existsSync(state)) continue;
    // The lease comes first (never waited for): a launcher holding it is still connecting its window.
    try {
      leases.push(acquirePrivateFileLock(join(state, "runtime-launch")));
    } catch (error) {
      return error instanceof PrivateFileBusyError
        ? `SyPi is starting in ${state}. Try again in a moment.`
        : `could not lock ${state}: ${message(error)}`;
    }
    if (runtime.alive(state)) {
      try {
        const busy = await runtime.retire(state);
        if (busy !== undefined)
          return `SyPi is busy in ${state} (${busy}). Finish or stop that work, then run again.`;
        await runtime.waitForExit(state);
      } catch (error) {
        return `could not stop the SyPi runtime in ${state}: ${message(error)}`;
      }
    }
    if (runtime.alive(state)) return `SyPi started again in ${state}. Quit it, then run again.`;
    await reapStaleSessions(sessionRegistryDirectory(state)).catch(() => 0);
  }
  return undefined;
}

/** `sypi --uninstall`: returns the exit code. Dry run unless `--apply` and a typed confirmation. */
export async function run(
  args: readonly string[],
  io: Io = processIo(),
  deps: UninstallDeps = {},
): Promise<number> {
  const parsed = splitFlags(
    args,
    ["--state-directory", "--confirm", ...WHERE_FLAGS],
    ["--apply", "--include-workspaces"],
  );
  const given = io.env["SYPI_HOME"];
  const problem =
    typeof parsed === "string"
      ? parsed
      : parsed.positional.length > 0
        ? "takes no arguments"
        : parsed.values.has("--confirm") && !parsed.on.has("--apply")
          ? "--confirm needs --apply"
          : parsed.values.has("--confirm") && parsed.values.get("--confirm") !== WORD
            ? `--confirm takes the word ${WORD}`
            : given !== undefined && given !== "" && !isAbsolute(given)
              ? `SYPI_HOME must be an absolute path, not ${JSON.stringify(given)}`
              : undefined;
  if (problem !== undefined || typeof parsed === "string") {
    io.err(`sypi --uninstall: ${problem}\n${USAGE}`);
    return 2;
  }
  const apply = parsed.on.has("--apply");
  const env = io.env;
  const userHome = env["HOME"] ?? homedir();
  const home = sypiHome(env);
  const xdg = env["XDG_STATE_HOME"];
  const legacy = join(
    xdg !== undefined && isAbsolute(xdg) ? xdg : join(userHome, ".local", "state"),
    "sypi",
  );
  const stateFlag = parsed.values.get("--state-directory");
  const homeState = join(home, "state");
  const runtimeStates = [
    ...new Set([
      homeState,
      ...(stateFlag === undefined ? [] : [resolve(io.cwd, stateFlag)]),
      legacy,
    ]),
  ];
  const outside = runtimeStates.filter(
    (state) =>
      state !== homeState && existsSync(state) && !physical(state).startsWith(`${physical(home)}/`),
  );
  const settings = readSettings(io, parsed.values);
  const checkout = deps.checkout ?? CHECKOUT;
  const plan = await inventory({
    home: existsSync(home) ? home : undefined,
    states: outside,
    userHome,
    tmp: deps.tmp ?? tmpdir(),
    uid: process.getuid?.() ?? -1,
    env,
    worktreeBases: [
      ...runtimeStates.map((state) => join(state, "worktrees")),
      ...(settings.worktreeBase === "" ? [] : [settings.worktreeBase]),
    ],
    branchPrefix: settings.branchPrefix,
    includeWorkspaces: parsed.on.has("--include-workspaces"),
  });
  const workspaces = knownWorkspaces(existsSync(home) ? home : undefined);
  const refusals = [
    ...(existsSync(home) ? [refusal(home, "home", { userHome, checkout, workspaces })] : []),
    ...outside.map((state) => refusal(state, "state", { userHome, checkout, workspaces })),
  ].filter((reason) => reason !== undefined);
  if (refusals.length > 0) {
    io.err(
      `sypi --uninstall: refusing, nothing was deleted:\n${refusals.map((r) => `  ${r}`).join("\n")}\n`,
    );
    return 1;
  }
  // The keychain is the OS's, so it is cleared even when this run keeps credentials in files.
  const keychain =
    deps.keychain ??
    (() =>
      resolveSecretStorage({
        platform: process.platform,
        env: { ...env, SYPI_CREDENTIAL_STORE: "auto" },
      }).backend);
  let store: SecretBackend | undefined;
  let keys: string[] = [];
  try {
    store = keychain();
    keys = store?.list().map((item) => item.account) ?? [];
  } catch (error) {
    io.err(`sypi --uninstall: could not read the keychain: ${message(error)}\n`);
  }
  const runOvnfs = deps.ovnfs ?? ((words) => ovnfs(words, io.cwd, settings.ovnfsPath));
  const state = ovnfsState(env, userHome);
  const cows = !existsSync(state)
    ? []
    : (await ovnfsRunning(state))
      ? cowCheckouts(await runOvnfs(["ls", "--json"]).catch(() => undefined))
      : ("stopped" as const);
  io.out(describe(plan, keys.length, cows, checkout, apply));
  // A changed worktree inside a folder that goes would go with it, so nothing is deleted until it is dealt with.
  const trapped = plan.worktrees.filter(
    (worktree) =>
      worktree.changed &&
      plan.remove.some((item) => physical(worktree.path).startsWith(`${physical(item.path)}/`)),
  );
  if (trapped.length > 0) {
    io.err(
      `sypi --uninstall: ${apply ? "refusing" : "--apply will refuse"}: these changed git worktrees lie inside folders it deletes. Apply or discard their changes first:\n${trapped.map((w) => `  ${w.path}`).join("\n")}\n`,
    );
    if (apply) return 1;
  }
  if (!apply) return 0;

  if (!parsed.values.has("--confirm")) {
    if (!io.interactive) {
      io.err(
        `sypi --uninstall: not a terminal; add --confirm ${WORD} to delete. Nothing was deleted.\n`,
      );
      return 1;
    }
    if ((await io.ask(`Type ${WORD} to delete everything above: `)).trim() !== WORD) {
      io.out("Nothing was deleted.\n");
      return 1;
    }
  }
  const leases: PrivateFileLease[] = [];
  const failed: string[] = [];
  try {
    const stopped = await stopRuntimes(runtimeStates, deps.runtime ?? processRuntime, leases);
    if (stopped !== undefined) {
      io.err(`sypi --uninstall: ${stopped} Nothing was deleted.\n`);
      return 1;
    }
    for (const worktree of plan.worktrees.filter((item) => !item.changed)) {
      const removed = await git(worktree.gitDirectory, ["worktree", "remove", worktree.path]);
      if (removed.code !== 0) {
        failed.push(`git worktree ${worktree.path}`);
        continue;
      }
      await git(worktree.gitDirectory, ["branch", "-D", worktree.branch]);
      await git(worktree.gitDirectory, ["worktree", "prune"]);
    }
    for (const account of keys) {
      try {
        store?.remove(account);
      } catch (error) {
        failed.push(`keychain ${account}: ${message(error)}`);
      }
    }
    for (const item of plan.remove) {
      try {
        // Never follows a symlink: a linked path loses only the link.
        rmSync(item.path, { recursive: true, force: true });
      } catch (error) {
        failed.push(`${item.path}: ${message(error)}`);
      }
    }
  } finally {
    for (const lease of leases) lease.release();
  }
  if (failed.length > 0) {
    io.err(`sypi --uninstall: could not delete:\n${failed.map((f) => `  ${f}`).join("\n")}\n`);
    return 1;
  }
  io.out("SyPi's data was deleted.\n");
  return 0;
}
