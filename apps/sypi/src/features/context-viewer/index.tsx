import { createElement } from "react";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Feature } from "../feature.ts";
import { createContextViewer } from "./model.ts";
import { ContextViewerSheet } from "./view.tsx";

export const CONTEXT_OPEN = "context.open";

/**
 * `/context`: a sheet listing what the next request carries (instructions, each turn's messages,
 * tool results and attachments) with estimated sizes, and a Drop per finished turn that leaves it
 * out of future requests. The saved messages are never deleted. Built per client: the blocks come
 * from the runtime.
 */
export function contextViewerFeature(deps: {
  readonly client: ClientStore;
  readonly control: RuntimeControl;
}): Feature {
  return {
    id: "context-viewer",
    install({ slots, actions, config }) {
      const viewer = createContextViewer({
        control: () => deps.control,
        config: () => config.get().contextView,
        running: () => {
          const state = deps.client.get();
          const session = state.activeSessionId;
          const runId =
            session === undefined ? undefined : state.entities.sessions[session]?.runIds.at(-1);
          return runId !== undefined && state.entities.runs[runId]?.status === "running";
        },
      });
      const sheet = slots.register({
        slot: "palette",
        owner: "context-viewer",
        op: { kind: "add" },
        render: () => createElement(ContextViewerSheet, { viewer }),
      });
      const undo = actions.provide({
        id: CONTEXT_OPEN,
        title: "Context viewer",
        run: () => viewer.open(),
      });
      return () => {
        undo();
        viewer.close();
        if (sheet.ok) sheet.registration.dispose();
      };
    },
  };
}
