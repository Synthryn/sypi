import type { ControlResult, RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import { createLibrary } from "./state.ts";
import { LibraryView } from "./view.tsx";

/** The declared action behind `/sessions` and its key. */
export const LIBRARY_OPEN = "session.switch";

/**
 * The full-screen session library over the runtime's session catalogue. It needs the runtime
 * control, so it is built per client like the features that talk to the runtime.
 */
export function libraryFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "library",
    install({ slots, actions, client, config }) {
      const library = createLibrary({
        control: () => deps.control.library,
        config: () => config.get().library,
        onOpen: async (session) => {
          const result: ControlResult = (await deps.control.library?.load?.(session)) ?? {
            ok: true,
          };
          if (result.ok) client.switchSession(session.id);
          return result;
        },
      });
      const unbind = bindPage(slots, "library", library.state, () => (
        <LibraryView library={library} />
      ));
      const undo = actions.provide({
        id: LIBRARY_OPEN,
        title: "Session library",
        run: () => library.open(),
      });
      return () => {
        undo();
        unbind();
      };
    },
  };
}
