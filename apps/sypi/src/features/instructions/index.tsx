import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import { createInstructions } from "./model.ts";
import { InstructionsView } from "./view.tsx";

export const INSTRUCTIONS_PREVIEW = "instructions.preview";

/**
 * `/instructions`: the composed instructions the next message would be admitted with. Reading
 * admits nothing; messages already sent or queued keep the instructions they captured.
 */
export function instructionsFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "instructions",
    install({ slots, actions, app }) {
      const page = createInstructions({ control: () => deps.control.instructionPreview, app });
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
      return () => {
        undo();
        unbind();
        page.dispose();
      };
    },
  };
}
