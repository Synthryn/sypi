import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import { createInstructions } from "./model.ts";
import { InstructionsView } from "./view.tsx";

export const INSTRUCTIONS_PREVIEW = "instructions.preview";
/** Re-reads an open preview; the runtime reads rule files afresh for every message anyway. */
export const INSTRUCTIONS_RELOAD = "instructions.reload";

/**
 * `/instructions`: the composed instructions the next message would be admitted with. Reading
 * admits nothing; messages already sent or queued keep the instructions they captured.
 */
export function instructionsFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "instructions",
    install({ slots, actions, app, config }) {
      const page = createInstructions({
        control: () => deps.control.instructionPreview,
        app,
        auto: () => config.get().reload.auto,
      });
      let auto = config.get().reload.auto;
      const stopAuto = config.subscribe(() => {
        if (auto === config.get().reload.auto) return;
        auto = config.get().reload.auto;
        page.rewatch();
      });
      const unbind = bindPage(
        slots,
        "instructions",
        page.state,
        () => <InstructionsView page={page} />,
        () => page.close(),
      );
      const undo = actions.provide({
        id: INSTRUCTIONS_PREVIEW,
        title: "Preview next-request instructions",
        slash: ["instructions"],
        async run() {
          await page.open();
        },
      });
      const reload = actions.provide({
        id: INSTRUCTIONS_RELOAD,
        title: "Reload rule files",
        palette: false,
        async run() {
          if (page.state.get().open) await page.refresh(true);
        },
      });
      return () => {
        reload();
        stopAuto();
        undo();
        unbind();
        page.dispose();
      };
    },
  };
}
