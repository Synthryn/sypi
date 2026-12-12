import { createElement } from "react";
import type { SkillsSource } from "../../runtime/skill-settings.ts";
import type { Feature } from "../feature.ts";
import { createSkills } from "./model.ts";
import { SkillsManager, SkillsSheet } from "./view.tsx";

export const SKILLS_OPEN = "skills.open";

/**
 * Skills settings: every skill with its description and source, turned on or off (saved where the
 * `skills.writeScope` setting says), and its file on request. In the Skills tab of Settings (slot
 * `settings.section.skills`) and in the palette behind `skills.open`. The `$` mention in the
 * composer picks from the same skills.
 */
export function skillsFeature(deps: {
  readonly source: SkillsSource;
  /** Called when a runtime is attached: the first one after a slow start, or another workspace's. */
  readonly onAttach?: (listener: () => void) => () => void;
}): Feature {
  return {
    id: "skills",
    install({ slots, actions, config }) {
      const skills = createSkills(deps.source, () => config.get().skills);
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
        for (const result of [section, sheet]) if (result.ok) result.registration.dispose();
      };
    },
  };
}
