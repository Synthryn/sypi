import { createElement } from "react";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Feature } from "../feature.ts";
import { APPROVAL_ACTIONS, createApprovals, type Approvals } from "./model.ts";
import { ApprovalDock } from "./view.tsx";

/**
 * The permission panel. Answering needs the runtime's control, which only `main` has, so like
 * run-control it is built per client and installed beside `FEATURES`. Its three actions are
 * declared with the shipped ones (keys, palette entries) and gain their handlers here.
 */
export function approvalsFeature(deps: {
  readonly client: ClientStore;
  readonly control: RuntimeControl;
}): { readonly feature: Feature; readonly approvals: Approvals } {
  const approvals = createApprovals(deps);
  const feature: Feature = {
    id: "approvals",
    install: ({ slots, actions, config }) => {
      slots.declare("approval", () =>
        createElement(ApprovalDock, { client: deps.client, approvals }),
      );
      slots.declare("approval.sheet", () =>
        createElement(ApprovalDock, { client: deps.client, approvals, floating: true }),
      );
      const undo = (["once", "session", "always", "deny"] as const).map((choice) =>
        actions.provide({
          id: APPROVAL_ACTIONS[choice],
          title: choice,
          run: approvals.handlers[choice],
        }),
      );
      const scrolls = [
        ["approval.scrollUp", -1, "line"],
        ["approval.scrollDown", 1, "line"],
        ["approval.pageUp", -1, "page"],
        ["approval.pageDown", 1, "page"],
      ] as const;
      for (const [id, direction, unit] of scrolls) {
        undo.push(
          actions.provide({
            id,
            title: id,
            run: () => approvals.scrollBy(direction, unit, config.get().approvals.smoothScroll),
          }),
        );
      }
      return () => {
        for (const step of undo.toReversed()) step();
      };
    },
  };
  return { feature, approvals };
}
