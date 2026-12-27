import { createStore } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { selectDraft } from "../../state/selectors.ts";
import type { Feature } from "../feature.ts";
import { showToast } from "../toasts/hub.ts";
import { startEdit, type EditSession } from "./model.ts";
import { DraftEditorView } from "./view.tsx";

const EDIT_DRAFT = "composer.editDraft";
/** An editor that ends sooner than this with nothing changed most likely opened a window of its own. */
const AT_ONCE_MS = 1500;

/**
 * Edit the draft in the person's own editor (`$VISUAL`, else `$EDITOR`): the draft goes to a
 * private temp file, the editor runs on a terminal surface over the window, and what it saved
 * replaces the draft when it ends. Leaving by the surface's escape chord keeps the old draft.
 */
export function draftEditorFeature(): Feature {
  return {
    id: "draft-editor",
    install({ slots, actions, client, app }) {
      const open = createStore<
        { edit: EditSession; session: string; draft: string; at: number } | undefined
      >(undefined);
      const close = (): void => {
        open.get()?.edit.dispose();
        open.set(undefined);
        // The composer was under the sheet.
        if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
      };
      const surface = slots.register({
        slot: "palette",
        owner: "draft-editor",
        op: { kind: "add" },
        render: () => <Editing />,
      });
      function Editing() {
        const current = useStore(open, (state) => state);
        if (current === undefined) return null;
        return (
          <DraftEditorView
            key={current.edit.file}
            edit={current.edit}
            done={() => {
              const text = current.edit.result();
              client.setDraft(current.session, text);
              close();
              if (text === current.draft && performance.now() - current.at < AT_ONCE_MS)
                showToast(app, {
                  tone: "warning",
                  text: `${current.edit.command} closed at once, so the draft is unchanged. If it opened its own window, add its wait option to $VISUAL or $EDITOR, for example "code --wait".`,
                });
            }}
            cancel={close}
          />
        );
      }
      const undo = actions.provide({
        id: EDIT_DRAFT,
        run() {
          const session = client.get().activeSessionId;
          if (session === undefined) return { ok: false, reason: "no session is open" };
          if (open.get() !== undefined) return { ok: true };
          const edit = startEdit(
            selectDraft(client.get(), session),
            app.get().runtime?.workspace ?? process.cwd(),
          );
          if (typeof edit === "string") return { ok: false, reason: edit };
          open.set({ edit, session, draft: edit.result(), at: performance.now() });
          return { ok: true };
        },
      });
      return () => {
        undo();
        open.get()?.edit.dispose();
        if (surface.ok) surface.registration.dispose();
      };
    },
  };
}
