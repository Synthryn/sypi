import type { ActionRegistry } from "../../actions/registry.ts";
import type { Feature } from "../feature.ts";
import { EditorView } from "./editor.tsx";
import type { Annotations, Target } from "./notes.ts";
import { NoteTray } from "./tray.tsx";

export { withAnnotations } from "./control.ts";
export { createAnnotations, type Annotations, type Target } from "./notes.ts";

export const ANNOTATE_ADD = "annotate.add";

/** Opens the note editor on `target` through the feature's action; says why when it cannot. */
export function annotate(actions: ActionRegistry, target: Target) {
  return actions.run(ANNOTATE_ADD, JSON.stringify(target));
}

/** Whether Annotate is installed (the entries and buttons that start it hide when it is not). */
export const canAnnotate = (actions: ActionRegistry): boolean =>
  actions.get(ANNOTATE_ADD) !== undefined;

/**
 * Notes pinned to lines of a message or a change: the editor for one note, and the tray in
 * `composer.attachments.annotate` listing the session's notes until `withAnnotations` sends them.
 */
export const annotateFeature = (annotations: Annotations): Feature => ({
  id: "annotate",
  install({ slots, client, actions, config }) {
    slots.declare("composer.attachments.annotate", () => (
      <NoteTray client={client} annotations={annotations} />
    ));
    const view = slots.register({
      slot: "palette",
      owner: "annotate",
      op: { kind: "add" },
      render: () => <EditorView annotations={annotations} />,
    });
    const undo = actions.provide({
      id: ANNOTATE_ADD,
      title: "Annotate",
      palette: false,
      run(argument) {
        if (!config.get().annotate.enabled)
          return {
            ok: false,
            reason: "Annotations are turned off in settings.",
          };
        const sessionId = client.get().activeSessionId;
        if (sessionId === undefined || argument === undefined)
          return { ok: false, reason: "There is no session to annotate." };
        annotations.editor.set({
          sessionId,
          target: JSON.parse(argument) as Target,
          range: "",
          note: "",
          problem: undefined,
        });
        return undefined;
      },
    });
    const stopConfig = config.subscribe(() => {
      if (config.get().annotate.enabled) return;
      annotations.editor.set(undefined);
      annotations.notes.set({});
    });
    return () => {
      stopConfig();
      undo();
      if (view.ok) view.registration.dispose();
      annotations.editor.set(undefined);
    };
  },
});
