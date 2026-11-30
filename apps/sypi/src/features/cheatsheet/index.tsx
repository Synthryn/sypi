import type { ReactElement } from "react";
import type { ActionRegistry } from "../../actions/registry.ts";
import { keyQuit } from "../../config/domains/keys.ts";
import { useStore } from "../../state/store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { CHEATSHEET_OPEN } from "./model.ts";
import { CheatsheetView } from "./view.tsx";

export { CHEATSHEET_OPEN };

const SETTINGS_OPEN = "settings.open";
const OWNER = "cheatsheet";

function Sheet({
  open,
  actions,
}: {
  readonly open: Store<boolean>;
  readonly actions: ActionRegistry;
}): ReactElement | null {
  const isOpen = useStore(open, (value) => value);
  if (!isOpen) return null;
  return (
    <CheatsheetView
      actions={actions}
      onClose={() => open.set(false)}
      onRebind={() => {
        open.set(false);
        // Settings opens on the Keys tab, where a chord setting lives.
        void actions.run(SETTINGS_OPEN, keyQuit.id);
      }}
    />
  );
}

/**
 * The keyboard shortcut sheet: every action with its current keys and slash names, by area,
 * searchable. Opens from `cheatsheet.open` (its key, `/keys`, and `?` in an empty composer).
 */
export const cheatsheetFeature: Feature = {
  id: OWNER,
  install({ slots, actions }) {
    const open = createStore(false);
    const registration = slots.register({
      slot: "palette",
      owner: OWNER,
      op: { kind: "add" },
      render: () => <Sheet open={open} actions={actions} />,
    });
    const undo = actions.provide({
      id: CHEATSHEET_OPEN,
      title: "Keyboard shortcuts",
      run: () => open.set(true),
    });
    return () => {
      undo();
      if (registration.ok) registration.registration.dispose();
      open.set(false);
    };
  },
};
