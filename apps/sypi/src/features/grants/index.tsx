import { createElement } from "react";
import type { GrantsSource } from "../../runtime/grants.ts";
import type { Feature } from "../feature.ts";
import { createGrants } from "./model.ts";
import { GrantsManager, GrantsSheet } from "./view.tsx";
import type { ToolSwitches } from "./tool-switches.ts";

export const GRANTS_OPEN = "grants.open";
export const GRANTS_FORGET = "grants.forget";

/**
 * Effective grants: every permission a profile holds, what it allows and where, and a revoke that
 * names the list the person saw. In the Permissions tab of Settings (slot `settings.section.tools-and-permissions`)
 * and in the palette behind `grants.open`, whose argument names the profile to list (the one the
 * runtime serves when none is given).
 */
export function grantsFeature(deps: {
  readonly source: GrantsSource;
  readonly tools: ToolSwitches;
  /** Called when a runtime is attached: the first one after a slow start, or another workspace's. */
  readonly onAttach?: (listener: () => void) => () => void;
}): Feature {
  return {
    id: "grants",
    install({ slots, actions, config }) {
      const grants = createGrants(deps.source, () => config.get().grants);
      const section = slots.register({
        slot: "settings.section.tools-and-permissions",
        owner: "grants",
        op: { kind: "add" },
        render: () => createElement(GrantsManager, { grants, tools: deps.tools }),
      });
      const sheet = slots.register({
        slot: "palette",
        owner: "grants",
        op: { kind: "add" },
        render: () => createElement(GrantsSheet, { grants, tools: deps.tools }),
      });
      const undo = [
        // A list read before the runtime served a profile (or that it refused) is read again from the one now attached.
        deps.onAttach?.(() => {
          const { status, profileId } = grants.state.get();
          if (status === "failed" || (status === "loading" && profileId === undefined))
            void grants.refresh();
        }) ?? (() => undefined),
        actions.provide({
          id: GRANTS_OPEN,
          run: (profileId) => grants.open(profileId === "" ? undefined : profileId),
        }),
        actions.provide({
          id: GRANTS_FORGET,
          title: "Forget all approvals",
          slash: ["forget-approvals"],
          hidden: true,
          // Opens the list and asks first; nothing is revoked until the person confirms.
          async run() {
            await grants.open(undefined);
            grants.requestForget();
          },
        }),
      ];
      return () => {
        for (const step of undo) step();
        grants.close();
        for (const result of [section, sheet]) if (result.ok) result.registration.dispose();
      };
    },
  };
}
