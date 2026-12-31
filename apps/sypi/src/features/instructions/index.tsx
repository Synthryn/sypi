import {
  loadConfiguredRuleFiles,
  parseRuleFileSetting,
  SOURCE_OFF,
} from "../../../../../packages/runtime/src/context/rule-files.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import { createInstructions, type RulesRead } from "./model.ts";
import { InstructionsView } from "./view.tsx";
import { INSTRUCTIONS_PREVIEW, INSTRUCTIONS_RELOAD } from "./ids.ts";

/** The profile in use, its settings as saved; refuses while a person's edits of it are unsaved. */
async function savedProfile({ editor, grants }: Pick<ProfileAdmin, "editor" | "grants">) {
  const id = grants.profile();
  if (id === undefined) return { ok: false as const, reason: "No profile is in use." };
  const opened = await editor.open(id);
  if (!opened.ok) return opened;
  if (opened.draft.dirty)
    return { ok: false as const, reason: "Save or discard the profile's unsaved edits first." };
  return { ok: true as const, id, context: opened.draft.context };
}

/** What the files of `sources` in the workspace say, as a message would carry them. */
export async function readRuleSources(
  admin: Pick<ProfileAdmin, "editor" | "grants">,
  workspace: string,
  sources: readonly string[],
): Promise<RulesRead> {
  const profile = await savedProfile(admin);
  if (!profile.ok) return profile;
  const found = await loadConfiguredRuleFiles(workspace, {
    ...profile.context,
    ruleFiles: sources.join(", "),
    extraRuleFiles: "",
    ruleUserFile: "",
  });
  const files = {
    ...found,
    sources: found.sources.filter(({ id }) => !id.endsWith(` (${SOURCE_OFF})`)),
  };
  return files.sources.length === 0
    ? { ok: false, reason: "Those rule files cannot be read here, so they stay off." }
    : { ok: true, files };
}

/** Adds the sources to the profile in use and saves it; refuses to save other unsaved edits along. */
export async function enableRuleSources(
  admin: Pick<ProfileAdmin, "editor" | "grants">,
  sources: readonly string[],
): Promise<string | undefined> {
  const profile = await savedProfile(admin);
  if (!profile.ok) return profile.reason;
  const current = parseRuleFileSetting(profile.context.ruleFiles) ?? [];
  const ruleFiles = [...new Set([...current, ...sources])].join(", ");
  const changed = await admin.editor.setContext(profile.id, { updates: { ruleFiles } });
  if (!changed.ok) return changed.reason;
  const saved = await admin.editor.save(profile.id);
  return saved.ok ? undefined : saved.reason;
}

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
        read: (sources) => readRuleSources(deps.admin, app.get().runtime?.workspace ?? "", sources),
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
