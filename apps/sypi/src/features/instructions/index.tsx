import { parseRuleFileSetting } from "../../../../../packages/runtime/src/context/rule-files.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import { createInstructions } from "./model.ts";
import { InstructionsView } from "./view.tsx";

/** Adds the sources to the profile in use and saves it; refuses to save other unsaved edits along. */
export async function enableRuleSources(
  { editor, grants }: Pick<ProfileAdmin, "editor" | "grants">,
  sources: readonly string[],
): Promise<string | undefined> {
  const id = grants.profile();
  if (id === undefined) return "No profile is in use.";
  const opened = await editor.open(id);
  if (!opened.ok) return opened.reason;
  if (opened.draft.dirty) return "Save or discard the profile's unsaved edits first.";
  const current = parseRuleFileSetting(opened.draft.context.ruleFiles) ?? [];
  const ruleFiles = [...new Set([...current, ...sources])].join(", ");
  const changed = await editor.setContext(id, { updates: { ruleFiles } });
  if (!changed.ok) return changed.reason;
  const saved = await editor.save(id);
  return saved.ok ? undefined : saved.reason;
}

export const INSTRUCTIONS_PREVIEW = "instructions.preview";
/** Re-reads an open preview; the runtime reads rule files afresh for every message anyway. */
export const INSTRUCTIONS_RELOAD = "instructions.reload";

/**
 * `/instructions`: the composed instructions the next message would be admitted with. Reading
 * admits nothing; messages already sent or queued keep the instructions they captured.
 */
export function instructionsFeature(deps: {
  readonly control: RuntimeControl;
  readonly admin: ProfileAdmin;
}): Feature {
  return {
    id: "instructions",
    install({ slots, actions, app, config }) {
      const page = createInstructions({
        control: () => deps.control.instructionPreview,
        app,
        auto: () => config.get().reload.auto,
        enable: (sources) => enableRuleSources(deps.admin, sources),
      });
      let auto = config.get().reload.auto;
      const stopAuto = config.subscribe(() => {
        if (auto === config.get().reload.auto) return;
        auto = config.get().reload.auto;
        page.rewatch();
      });
      const unbind = bindPage(
        slots,
        "instructions",
        page.state,
        () => <InstructionsView page={page} />,
        () => page.close(),
      );
      const undo = actions.provide({
        id: INSTRUCTIONS_PREVIEW,
        title: "Preview next-request instructions",
        slash: ["instructions"],
        async run() {
          await page.open();
        },
      });
      const reload = actions.provide({
        id: INSTRUCTIONS_RELOAD,
        title: "Reload rule files",
        palette: false,
        async run() {
          if (page.state.get().open) await page.refresh(true);
        },
      });
      return () => {
        reload();
        stopAuto();
        undo();
        unbind();
        page.dispose();
      };
    },
  };
}
