import { createElement } from "react";
import type { SkillsSource } from "../../runtime/skill-settings.ts";
import { createStore } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { editFile, type EditSession } from "../draft-editor/model.ts";
import { DraftEditorView } from "../draft-editor/view.tsx";
import type { Feature } from "../feature.ts";
import { createSkills } from "./model.ts";
import type { SkillUses } from "./uses.ts";
import { SkillsManager, SkillsSheet } from "./view.tsx";

export const SKILLS_OPEN = "skills.open";

/**
 * Skills settings: every skill with its description, source, estimated tokens and times used,
 * turned on or off (saved where the `skills.writeScope` setting says), its file on request, edited
 * in your editor, and its folder deleted after a confirm. In the Skills tab of Settings (slot
 * `settings.section.skills`) and in the palette behind `skills.open`. The `$` mention in the
 * composer picks from the same skills.
 */
export function skillsFeature(deps: {
  readonly source: SkillsSource;
  /** How often each skill was invoked; absent: every count reads 0. */
  readonly uses?: SkillUses;
  /** Called when a runtime is attached: the first one after a slow start, or another workspace's. */
  readonly onAttach?: (listener: () => void) => () => void;
}): Feature {
  return {
    id: "skills",
    install({ slots, actions, config, app }) {
      const editing = createStore<EditSession | undefined>(undefined);
      const skills = createSkills(deps.source, () => config.get().skills, {
        ...(deps.uses === undefined ? {} : { uses: deps.uses }),
        profile: () => app.get().runtime?.profile ?? "Default",
        edit(path) {
          if (editing.get() !== undefined) return undefined;
          const session = editFile(path, app.get().runtime?.workspace ?? process.cwd());
          if (typeof session === "string") return session;
          editing.set(session);
          return undefined;
        },
      });
      const endEdit = (): void => {
        editing.set(undefined);
        void skills.refresh();
      };
      function Editing() {
        const session = useStore(editing, (state) => state);
        if (session === undefined) return null;
        return createElement(DraftEditorView, {
          key: session.file,
          edit: session,
          title: "Editing the skill · Ctrl+\\ closes the editor",
          done: endEdit,
          cancel: endEdit,
        });
      }
      const section = slots.register({
        slot: "settings.section.skills",
        owner: "skills",
        op: { kind: "add" },
        render: () => createElement(SkillsManager, { skills }),
      });
      const sheet = slots.register({
        slot: "palette",
        owner: "skills",
        op: { kind: "add" },
        render: () => createElement(SkillsSheet, { skills }),
      });
      const editor = slots.register({
        slot: "palette",
        owner: "skills-editor",
        op: { kind: "add" },
        render: () => createElement(Editing),
      });
      const undo = actions.provide({ id: SKILLS_OPEN, title: "Skills", run: () => skills.open() });
      // A list the starting runtime could not give is read again from the one now attached.
      const stopAttach =
        deps.onAttach?.(() => {
          if (skills.state.get().status === "failed") void skills.refresh();
        }) ?? (() => undefined);
      return () => {
        stopAttach();
        undo();
        skills.close();
        editing.get()?.dispose();
        for (const result of [section, sheet, editor]) if (result.ok) result.registration.dispose();
      };
    },
  };
}
