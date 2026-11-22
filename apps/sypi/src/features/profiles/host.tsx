import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import type { EditorPage } from "./editor-model.ts";
import { RuntimeProfilesView } from "./editor-view.tsx";
import type { ProfilesPage } from "./page.ts";
import type { ProfileStore } from "./store.ts";
import { ProfilesView } from "./view.tsx";

/** One page, two panes: the runtime's profiles first, the client settings layer on the other tab. */
export function ProfilesHost({
  page,
  store,
  editor,
}: {
  readonly page: ProfilesPage;
  readonly store: ProfileStore;
  readonly editor: EditorPage;
}): ReactElement {
  const tab = useStore(editor.state, (s) => s.tab);
  if (tab === "client")
    return <ProfilesView page={page} store={store} onRuntime={() => editor.setTab("runtime")} />;
  return (
    <RuntimeProfilesView
      page={editor}
      onClient={() => {
        page.open();
        editor.setTab("client");
      }}
    />
  );
}
