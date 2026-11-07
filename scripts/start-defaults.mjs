// The defaults `npm run start` adds to the TUI command line (see start.mjs).
import { mkdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** `args` plus the private state directory and workspace the caller did not name. */
export function startArguments(args, { env, home, cwd }) {
  const has = (flag) => args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
  const launch = [...args];
  if (has("--socket-path")) return launch;
  if (!has("--state-directory")) {
    // Per the XDG spec an empty or relative value is ignored.
    const xdg = env.XDG_STATE_HOME;
    const base = xdg && isAbsolute(xdg) ? xdg : join(home, ".local", "state");
    const state = join(base, "sypi");
    mkdirSync(state, { recursive: true, mode: 0o700 });
    // The runtime refuses symlinked state paths (macOS /tmp, /var); pass the physical path.
    launch.push("--state-directory", realpathSync(state));
  }
  if (!has("--workspace")) {
    const origin = env.INIT_CWD || cwd;
    let workspace;
    try {
      workspace = realpathSync(origin);
      if (!statSync(workspace).isDirectory()) throw new Error("not a directory");
    } catch {
      throw new Error(
        `sypi start: the directory npm was started from (${origin}) no longer exists; ` +
          "run from an existing directory or pass --workspace",
      );
    }
    launch.push("--workspace", workspace);
  }
  return launch;
}
