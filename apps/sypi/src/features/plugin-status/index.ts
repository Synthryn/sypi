import type { Registration } from "../../slots/registry.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { Feature } from "../feature.ts";
import { statusLines } from "../plugin-views/status.ts";
import { expandTemplate } from "./template.ts";

/**
 * Draws what packages publish for the status line (views placed on the `running-work` surface) as
 * segments `statusline.segment.<package>.<view>`: they come and go as the package publishes, and
 * the status line's own layout settings decide where they sit and whether unlisted ones show. A
 * view whose root is `badges` carries a tone, drawn with the theme's colour for it.
 */
export function pluginStatusFeature(deps: { readonly views: PluginViews }): Feature {
  return {
    id: "plugin-status",
    install({ slots }) {
      const drawn = new Map<string, { text: string; tone: string; registration: Registration }>();
      function sync(): void {
        const now = new Map(statusLines(deps.views).map((line) => [line.id, line]));
        for (const [id, entry] of drawn) {
          const line = now.get(id);
          if (line?.text === entry.text && line.tone === entry.tone) continue;
          entry.registration.dispose();
          drawn.delete(id);
        }
        for (const [id, { text, tone }] of now) {
          if (text === "" || drawn.has(id)) continue;
          const result = slots.register({
            slot: `statusline.segment.${id}`,
            owner: "plugin-status",
            op: { kind: "add" },
            render: ((data: { readonly now: number }) => {
              const shown = expandTemplate(text, data.now);
              return { text: shown.text, tone, ...(shown.minute ? { refresh: "minute" } : {}) };
            }) as never,
          });
          if (result.ok) drawn.set(id, { text, tone, registration: result.registration });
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
