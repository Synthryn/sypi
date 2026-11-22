// The defaults `pnpm run start` adds to the TUI command line (see start.mjs).
import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { ensureHome, resolveHome } from "./sypi-home.mjs";

/** `args` plus the private state directory and workspace the caller did not name. */
export function startArguments(args, { env, home, cwd }) {
  const has = (flag) => args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
  const launch = [...args];
  if (has("--socket-path")) return launch;
  if (!has("--state-directory")) {
    const sypiHome = resolveHome({ env, home });
    ensureHome(sypiHome);
    // The runtime refuses symlinked state paths (macOS /tmp, /var); pass the physical path.
    launch.push("--state-directory", realpathSync(join(sypiHome, "state")));
  }
  if (!has("--workspace")) {
    const origin = env.INIT_CWD || cwd;
    let workspace;
    try {
      workspace = realpathSync(origin);
      if (!statSync(workspace).isDirectory()) throw new Error("not a directory");
    } catch {
      throw new Error(
        `sypi start: the directory pnpm was started from (${origin}) no longer exists; ` +
          "run from an existing directory or pass --workspace",
      );
    }
    launch.push("--workspace", workspace);
  }
  return launch;
}
