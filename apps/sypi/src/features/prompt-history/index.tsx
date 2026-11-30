import type { RuntimeControl } from "../../runtime/control.ts";
import { createStore } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { createEditing } from "./edit.ts";
import {
  MESSAGE_EDIT,
  MESSAGE_EDIT_CANCEL,
  MESSAGE_EDIT_LAST,
  MESSAGE_RESEND,
  PROMPT_SEARCH,
} from "./ids.ts";
import { createRecall, type SearchState } from "./recall.ts";
import { SearchView } from "./search-view.tsx";
import { EditBanner, EditButton } from "./views.tsx";

export { MESSAGE_EDIT, MESSAGE_EDIT_CANCEL, MESSAGE_EDIT_LAST, MESSAGE_RESEND, PROMPT_SEARCH };

/**
 * Earlier prompts and edited messages: a prompt search over this session and every session, and
 * editing a past message so that sending it branches the session from just before it. Like the
 * library it needs the runtime control for the saved messages of other sessions.
 */
export function promptHistoryFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "prompt-history",
    install({ slots, actions, client, config }) {
      const state = createStore<SearchState | undefined>(undefined);
      const recall = createRecall({ client, config, actions, control: deps.control, state });
      const editing = createEditing({ client, config, actions });
      const search = slots.register({
        slot: "palette",
        owner: "prompt-history",
        op: { kind: "add" },
        render: () => <SearchView state={state} recall={recall} />,
      });
      slots.declare("composer.banner", () => <EditBanner client={client} />);
      slots.declare("message.user.actions", ((props: { readonly messageId: string }) => (
        <EditButton client={client} messageId={props.messageId} />
      )) as never);
      const undo = [
        actions.provide({
          id: PROMPT_SEARCH,
          title: "Search prompt history",
          run: () => recall.toggle(),
        }),
        actions.provide({
          id: MESSAGE_EDIT,
          title: "Edit a message",
          palette: false,
          run: (id) => editing.start(id),
        }),
        actions.provide({
          id: MESSAGE_EDIT_LAST,
          title: "Edit last message",
          run: () => editing.start(undefined),
        }),
        actions.provide({ id: MESSAGE_EDIT_CANCEL, title: "Cancel editing", run: editing.cancel }),
        actions.provide({
          id: MESSAGE_RESEND,
          title: "Resend edited message",
          palette: false,
          run: (text) => editing.resend(text),
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        if (search.ok) search.registration.dispose();
        state.set(undefined);
      };
    },
  };
}
