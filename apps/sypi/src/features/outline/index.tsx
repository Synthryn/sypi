import type { Registration } from "../../slots/registry.ts";
import { createStore } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { REVEAL_ACTION } from "../transcript/index.ts";
import { OutlineList, OutlinePicker } from "./view.tsx";

export const OUTLINE_OPEN = "outline.open";
const OWNER = "outline";

/**
 * The transcript outline: `/outline` opens a popover of the conversation's requests (first line,
 * how many tools each used) and the headings of their replies, and scrolls to the chosen one; the
 * requests can also live in the right sidebar. Turned off, the command and the sidebar module are absent.
 */
export const outline: Feature = {
  id: "outline",
  install({ slots, client, actions, config, app }) {
    const open = createStore(false);
    const reveal = (turn: { readonly id: string }): void => {
      open.set(false);
      void actions.run(REVEAL_ACTION, turn.id);
    };
    let undo: (() => void) | undefined;
    let sidebar: Registration | undefined;
    const sync = (): void => {
      const { enabled, sidebar: wantSidebar } = config.get().outline;
      if (enabled && undo === undefined) {
        const action = actions.register({
          id: OUTLINE_OPEN,
          title: "Outline of the conversation",
          slash: ["outline"],
          owner: "core",
          run: () => open.set(true),
        });
        const picker = slots.register({
          slot: "palette",
          owner: OWNER,
          op: { kind: "add" },
          render: () => <OutlinePicker client={client} open={open} reveal={reveal} />,
        });
        undo = () => {
          action();
          if (picker.ok) picker.registration.dispose();
          open.set(false);
        };
      } else if (!enabled && undo !== undefined) {
        undo();
        undo = undefined;
      }
      const want = enabled && (wantSidebar || app.get().sidebars?.right === true);
      if (want && sidebar?.active !== true) {
        const result = slots.register({
          slot: "sidebar.right",
          owner: OWNER,
          op: { kind: "add" },
          render: () => <OutlineList app={app} client={client} reveal={reveal} />,
        });
        sidebar = result.ok ? result.registration : undefined;
      } else if (!want) {
        sidebar?.dispose();
        sidebar = undefined;
      }
    };
    sync();
    const stops = [config.subscribe(sync), app.subscribe(sync)];
    return () => {
      for (const stop of stops) stop();
      sidebar?.dispose();
      undo?.();
      undo = undefined;
    };
  },
};
