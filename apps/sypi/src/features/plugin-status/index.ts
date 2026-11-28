import type { Registration } from "../../slots/registry.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { Feature } from "../feature.ts";
import { statusLines } from "../plugin-views/status.ts";

/**
 * Draws what packages publish for the status line (views placed on the `running-work` surface) as
 * segments `statusline.segment.<package>.<view>`: they come and go as the package publishes, and
 * the status line's own layout settings decide where they sit and whether unlisted ones show.
 */
export function pluginStatusFeature(deps: { readonly views: PluginViews }): Feature {
  return {
    id: "plugin-status",
    install({ slots }) {
      const drawn = new Map<string, { text: string; registration: Registration }>();
      function sync(): void {
        const now = new Map(statusLines(deps.views).map((line) => [line.id, line.text]));
        for (const [id, entry] of drawn) {
          if (now.get(id) === entry.text) continue;
          entry.registration.dispose();
          drawn.delete(id);
        }
        for (const [id, text] of now) {
          if (text === "" || drawn.has(id)) continue;
          const result = slots.register({
            slot: `statusline.segment.${id}`,
            owner: "plugin-status",
            op: { kind: "add" },
            render: (() => text) as never,
          });
          if (result.ok) drawn.set(id, { text, registration: result.registration });
        }
      }
      const stop = deps.views.subscribe(sync);
      sync();
      return () => {
        stop();
        for (const entry of drawn.values()) entry.registration.dispose();
        drawn.clear();
      };
    },
  };
}
