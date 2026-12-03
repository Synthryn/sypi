import { toolActivity } from "../../config/domains/chat.ts";
import { transcriptThinkingHidden } from "../../config/domains/transcript.ts";
import type { SettingDefinition } from "../../config/registry.ts";
import type { Settings } from "../../config/settings.ts";
import type { Feature } from "../feature.ts";

export const THINKING_TOGGLE = "thinking.toggle";
export const TOOL_ACTIVITY_CYCLE = "tools.activity.cycle";

/** What the tool activity levels are called on screen; the setting keeps `concise` for the short one. */
export const ACTIVITY_NAMES: Readonly<Record<string, string>> = {
  detailed: "Detailed",
  concise: "Short",
  hidden: "Hidden",
};

/**
 * The keys that flip a display setting while the conversation stays open: the model's thinking
 * (shown or hidden) and how much of each tool call shows (detailed, short, hidden). Each writes
 * the setting, so the Settings page and the key always agree, and it is kept for the next run.
 */
export function keyTogglesFeature(deps: { readonly settings: Settings }): Feature {
  const write = <T>(definition: SettingDefinition<T>, value: T): void => {
    if (!deps.settings.set(definition, value, "global").ok)
      deps.settings.set(definition, value, "live");
  };
  return {
    id: "key-toggles",
    install({ actions, config }) {
      const undo = [
        actions.provide({
          id: THINKING_TOGGLE,
          title: "Show or hide thinking",
          run() {
            const hide = !config.get().transcript.thinkingHidden;
            write(transcriptThinkingHidden, hide);
            return { ok: true, message: hide ? "Thinking hidden" : "Thinking shown" };
          },
        }),
        actions.provide({
          id: TOOL_ACTIVITY_CYCLE,
          title: "Cycle tool activity",
          run() {
            const levels = toolActivity.options ?? [];
            const now = config.get().chat.toolActivity;
            const next = levels[(levels.indexOf(now) + 1) % levels.length] as typeof now;
            write(toolActivity, next);
            return { ok: true, message: `Tool activity: ${ACTIVITY_NAMES[next] ?? next}` };
          },
        }),
      ];
      return () => undo.forEach((stop) => stop());
    },
  };
}
