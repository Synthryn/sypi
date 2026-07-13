/**
 * jardopi-profile — active-context switcher (PLAN Part 5, extension #1).
 *
 * `/profile` lists profiles and marks the active one; `/profile <name>`
 * switches by writing `jardopi/state.json` via core. Thin by design (P3):
 * every other extension self-reads the active profile through core.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeProfile, listProfiles, setActiveProfile } from "../../core/index.ts";

export default function (pi: ExtensionAPI): void {
  pi.registerCommand("profile", {
    description: "List profiles or switch the active one: /profile [name]",
    handler: async (args, ctx): Promise<void> => {
      const name = args.trim();
      if (name === "") {
        const profiles = listProfiles();
        if (profiles.length === 0) {
          ctx.ui.notify("no profiles found", "warning");
          return;
        }
        const active = activeProfile(ctx.cwd);
        const lines = profiles.map((p) => (p === active ? `* ${p} (active)` : `  ${p}`));
        ctx.ui.notify(`profiles:\n${lines.join("\n")}`, "info");
        return;
      }
      try {
        setActiveProfile(name);
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
        return;
      }
      ctx.ui.notify(`profile: ${name}`, "info");
    },
  });
}
