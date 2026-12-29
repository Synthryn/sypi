import { createElement } from "react";
import type { Settings } from "../../config/settings.ts";
import type { SlotRegistry } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import { GRANTS_OPEN } from "../grants/index.tsx";
import { startersOf } from "../onboarding/flow.ts";
import { createEditorPage } from "./editor-model.ts";
import { hideForPage, pageContained } from "../page.ts";
import { createProfilesPage } from "./page.ts";
import { followProfiles, type FollowedProfiles } from "./follow.ts";
import { ProfilesHost } from "./host.tsx";

const PROFILE_PICK = "profile.pick";
const OWNER = "profiles";

/**
 * The Profiles page behind `/profile`. The runtime's profiles are its primary object: name,
 * instructions, skills, model, account and plugin inheritance, package and context settings,
 * grants, portable export and import, each edited as a draft until saved. Beside them, the
 * client settings layer: profiles of settings with inheritance, the active one following the
 * `profiles.active` setting live. Runs already in flight keep the configuration they started
 * with; a switch only changes what later work reads.
 */
export function profilesFeature(deps: {
  readonly settings: Settings;
  readonly home: string;
  readonly admin: ProfileAdmin;
  readonly onAttach?: (listener: () => void) => () => void;
  /** Already following; its owner stops it. */
  readonly followed?: FollowedProfiles;
}): Feature {
  return {
    id: "profiles",
    install(context) {
      const { slots, actions, config } = context;
      const followed = deps.followed ?? followProfiles(context, deps);
      const { store } = followed;
      const page = createProfilesPage({
        store,
        settings: deps.settings,
        messages: () => config.get().profiles,
      });
      const editor = createEditorPage({
        admin: deps.admin,
        config: () => config.get().profileEditor,
        folderRows: () => config.get().importSheet.folderRows,
        openGrants: (profileId) => void actions.run(GRANTS_OPEN, profileId),
        starters: () => startersOf(config.get().onboarding.starters),
      });
      let shown: (() => void) | undefined;
      const show = (slotsOf: SlotRegistry): (() => void) => {
        const held = [
          slotsOf.register({
            slot: "transcript",
            owner: OWNER,
            op: { kind: "replace" },
            priority: 1000,
            render: pageContained(
              OWNER,
              () => editor.close(),
              () => createElement(ProfilesHost, { page, store, editor }),
            ),
          }),
          ...hideForPage(slotsOf, OWNER, 1000),
        ];
        return () => {
          for (const result of held) if (result.ok) result.registration.dispose();
        };
      };
      const sync = (): void => {
        const open = editor.state.get().open;
        if (open && shown === undefined) shown = show(slots);
        else if (!open && shown !== undefined) {
          shown();
          shown = undefined;
          page.close();
        }
      };
      const stops = [
        editor.state.subscribe(sync),
        deps.onAttach?.(() => void editor.reattached()) ?? (() => undefined),
        // The client pane closes itself on Escape; the whole page goes with it.
        page.state.subscribe(() => {
          if (!page.state.get().open && editor.state.get().tab === "client") editor.close();
        }),
      ];
      const undo = actions.provide({
        id: PROFILE_PICK,
        run: (name) => {
          if (name === undefined || name === "") void editor.open();
          else page.switchTo(name);
        },
      });
      return () => {
        undo();
        for (const stop of stops) stop();
        if (deps.followed === undefined) followed.stop();
        shown?.();
        shown = undefined;
      };
    },
  };
}
