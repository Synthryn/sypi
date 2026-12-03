import type { Registration } from "../../slots/registry.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { Feature } from "../feature.ts";
import { COMMAND_NAME } from "../../../../../packages/protocol/src/plugin-contribution-guards.ts";
import { commandActionId } from "../plugin-views/commands.ts";
import { statusLines } from "../plugin-views/status.ts";
import { expandTemplate } from "./template.ts";

/** Views of the first-party packages that answer to a short segment id: `pr` and `quota`. */
const SHORT_ID: Readonly<Record<string, string>> = {
  "github.pr": "pr",
  "usage-insights.quota": "quota",
};

/** The pull request view: git data, hidden when `git.enabled` is off. */
const PR_VIEW = "github.pr";

/**
 * Draws what packages publish for the status line (views placed on the `running-work` surface) as
 * segments `statusline.segment.<package>.<view>`: they come and go as the package publishes, and
 * the status line's own layout settings decide where they sit and whether unlisted ones show. A
 * view whose root is `badges` carries a tone, drawn with the theme's colour for it.
 */
export function pluginStatusFeature(deps: { readonly views: PluginViews }): Feature {
  return {
    id: "plugin-status",
    install({ slots, config }) {
      const drawn = new Map<
        string,
        { text: string; tone: string; press: string | undefined; registration: Registration }
      >();
      function sync(): void {
        const now = new Map(
          config.get().statusline.pluginStatus
            ? statusLines(deps.views)
                .filter((line) => line.id !== PR_VIEW || config.get().git.enabled)
                .map((line) => [line.id, line])
            : [],
        );
        for (const [id, entry] of drawn) {
          const line = now.get(id);
          if (line?.text === entry.text && line.tone === entry.tone && line.press === entry.press)
            continue;
          entry.registration.dispose();
          drawn.delete(id);
        }
        for (const [id, { text, tone, press, packageId }] of now) {
          if (text === "" || drawn.has(id)) continue;
          // Only the package's own command, by the same rule as a `client:run` button; a press runs it, nothing else does.
          const action =
            press !== undefined && COMMAND_NAME.test(press)
              ? commandActionId(packageId, press)
              : undefined;
          const result = slots.register({
            slot: `statusline.segment.${SHORT_ID[id] ?? id}`,
            owner: "plugin-status",
            op: { kind: "add" },
            render: (data: { readonly now: number }) => {
              const shown = expandTemplate(text, data.now);
              return {
                text: shown.text,
                tone,
                ...(shown.minute ? { refresh: "minute" } : {}),
                ...(action === undefined ? {} : { action }),
              };
            },
          });
          if (result.ok) drawn.set(id, { text, tone, press, registration: result.registration });
        }
      }
      const stopViews = deps.views.subscribe(sync);
      const stopConfig = config.subscribe(sync);
      sync();
      return () => {
        stopViews();
        stopConfig();
        for (const entry of drawn.values()) entry.registration.dispose();
        drawn.clear();
      };
    },
  };
}
