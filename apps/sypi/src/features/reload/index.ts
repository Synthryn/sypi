import { fill } from "../../text/template.ts";
import type { Feature } from "../feature.ts";
import { EXTENSIONS_RELOAD } from "../extensions/index.tsx";
import { INSTRUCTIONS_RELOAD } from "../instructions/index.tsx";
import { PROMPTS_RELOAD } from "../prompts/index.tsx";
import { SKILLS_RELOAD } from "../skills/index.tsx";

export const RELOAD = "reload.run";

/** What `/reload` reads again, by the action that does it; a part whose feature is off is left out. */
const PARTS = [
  [INSTRUCTIONS_RELOAD, "rule files"],
  [SKILLS_RELOAD, "skills"],
  [PROMPTS_RELOAD, "saved prompts and commands"],
  [EXTENSIONS_RELOAD, "plugins"],
] as const;

/**
 * `/reload` (also `/refresh`): reads rule files, skills, saved prompts, commands and plugins
 * again. It exists only while `reload.auto` is off; with it on, each of those follows its files
 * by itself and the command is not offered.
 */
export function reloadFeature(): Feature {
  return {
    id: "reload",
    install({ actions, config }) {
      let undo: (() => void) | undefined;
      const sync = (): void => {
        const wanted = !config.get().reload.auto;
        if (wanted && undo === undefined) {
          undo = actions.provide({
            id: RELOAD,
            title: "Reload from disk",
            icon: "refresh",
            slash: ["reload", "refresh"],
            async run() {
              const ui = config.get().reload;
              const done: string[] = [];
              const failed: string[] = [];
              for (const [id, what] of PARTS) {
                if (actions.get(id) === undefined) continue;
                const result = await actions.run(id);
                (result.ok ? done : failed).push(what);
              }
              if (failed.length > 0) {
                return { ok: false, reason: fill(ui.failed, { what: failed.join(", ") }) };
              }
              return { ok: true, message: fill(ui.done, { what: done.join(", ") }) };
            },
          });
        } else if (!wanted && undo !== undefined) {
          undo();
          undo = undefined;
        }
      };
      sync();
      const stop = config.subscribe(sync);
      return () => {
        stop();
        undo?.();
      };
    },
  };
}
