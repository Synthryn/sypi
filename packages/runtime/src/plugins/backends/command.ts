import { existsSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { sandboxed } from "../../commands/sandbox.ts";
import { SandboxRefused } from "../../commands/sandbox-git.ts";
import { commandSafety } from "../../sessions/command-policy.ts";
import type { InstallReceiptStore } from "../install-receipts.ts";
import { confinesPlugin } from "../sandbox-placement.ts";
import { EffectFailure, EffectRefusal, type EffectBackend } from "../effects.ts";
import { realPath } from "../../../../protocol/src/real-path.ts";

const refused = (reason: string) =>
  new EffectFailure({ effects: "none", reason: reason.slice(0, 512) });

const below = (root: string, folder: string) => {
  const rel = relative(root, folder);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/**
 * The real folder `cwd` names and the folder the command may write to: the workspace, or for a folder
 * below the package's own `data` folder just that folder.
 */
function placed(root: string, cwd: string, data: string | undefined) {
  let folder: string;
  try {
    folder = realPath(resolve(root, cwd));
    if (!statSync(folder).isDirectory()) throw new Error("not a folder");
  } catch {
    throw refused("folder-missing");
  }
  if (below(root, folder)) return { cwd: folder, root, gitWrites: true };
  if (data !== undefined && existsSync(data)) {
    const own = realPath(data);
    if (folder !== own && below(own, folder)) {
      // Its repository may be the person's own, so git there can be read and not changed.
      return { cwd: folder, root: folder, gitWrites: false };
    }
  }
  throw refused("outside-workspace");
}

/**
 * `command.prepare`: applies the person's command rules to `argv` and hands back what the package has
 * to start in its place, wrapped in the sandbox the person chose. The package names neither. An
 * official package's own process is not sandboxed, so this holds for packages that start only what it
 * returns. A confined package is returned `argv` as it is: its process is already in the sandbox,
 * which its children inherit and which cannot be entered twice.
 */
export function createCommandBackend(
  workspace: string,
  dataFolder?: (owner: { readonly origin: string; readonly id: string }) => string,
  installs?: Pick<InstallReceiptStore, "isOfficial">,
): EffectBackend {
  return {
    capMs: 120_000,
    async prepare(effect, context) {
      if (effect.kind !== "command.prepare") throw new EffectRefusal("unavailable");
      const [executable = "", ...argv] = effect.argv;
      const check = () => {
        const { cwd, root, gitWrites } = placed(
          realPath(workspace),
          effect.cwd,
          dataFolder?.(context.occurrence.instance.package),
        );
        const command = { executable, argv, cwd };
        const { refusal } = commandSafety(command);
        if (refusal !== undefined) throw refused(refusal);
        return { command, root, gitWrites };
      };
      check();
      return {
        dispatch: () => {
          context.assertCurrent();
          // Judged again: the person may have changed a rule while the question was open.
          const { command, root, gitWrites } = check();
          if (installs && confinesPlugin(context.occurrence.instance.package, installs))
            return Promise.resolve({ executable, argv });
          try {
            const run = sandboxed({ ...command, gitWrites }, root);
            return Promise.resolve({ executable: run.executable, argv: [...run.argv] });
          } catch (error) {
            throw error instanceof SandboxRefused ? refused(error.message) : error;
          }
        },
        release() {},
      };
    },
  };
}

/** The approval text: the words to be run, quoted where a space or newline would hide their edges. */
export const describeCommand = (argv: readonly string[], cwd: string): string =>
  `Run ${argv.map((word) => (/^[\w./:=@+-]+$/u.test(word) ? word : JSON.stringify(word))).join(" ")} in ${cwd}`;
