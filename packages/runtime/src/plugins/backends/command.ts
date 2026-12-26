import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { sandboxed } from "../../commands/sandbox.ts";
import { commandSafety } from "../../sessions/command-policy.ts";
import { EffectFailure, EffectRefusal, type EffectBackend } from "../effects.ts";

const refused = (reason: string) =>
  new EffectFailure({ effects: "none", reason: reason.slice(0, 512) });

/** The real folder `cwd` names, which must be the workspace or inside it. */
function inside(root: string, cwd: string): string {
  let folder: string;
  try {
    folder = realpathSync(resolve(root, cwd));
    if (!statSync(folder).isDirectory()) throw new Error("not a folder");
  } catch {
    throw refused("folder-missing");
  }
  const rel = relative(root, folder);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw refused("outside-workspace");
  return folder;
}

/**
 * `command.prepare`: applies the person's command rules to `argv` and hands back what the package has
 * to start in its place, wrapped in the sandbox the person chose. The package names neither. The
 * package's own process is not sandboxed, so this holds for packages that start only what it returns.
 */
export function createCommandBackend(workspace: string): EffectBackend {
  return {
    capMs: 120_000,
    async prepare(effect, context) {
      if (effect.kind !== "command.prepare") throw new EffectRefusal("unavailable");
      const [executable = "", ...argv] = effect.argv;
      const check = () => {
        const root = realpathSync(workspace);
        const command = { executable, argv, cwd: inside(root, effect.cwd) };
        const { refusal } = commandSafety(command);
        if (refusal !== undefined) throw refused(refusal);
        return { command, root };
      };
      check();
      return {
        dispatch: () => {
          context.assertCurrent();
          // Judged again: the person may have changed a rule while the question was open.
          const { command, root } = check();
          const run = sandboxed(command, root);
          return Promise.resolve({ executable: run.executable, argv: [...run.argv] });
        },
        release() {},
      };
    },
  };
}

/** The approval text: the words to be run, quoted where a space or newline would hide their edges. */
export const describeCommand = (argv: readonly string[], cwd: string): string =>
  `Run ${argv.map((word) => (/^[\w./:=@+-]+$/u.test(word) ? word : JSON.stringify(word))).join(" ")} in ${cwd}`;
