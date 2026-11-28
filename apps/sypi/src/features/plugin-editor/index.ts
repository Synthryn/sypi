import type { PluginOpenFile, RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { PANES_NVIM } from "../panes/model.ts";

/** What the editor pane's action takes for a package's request: `path`, or `path:line`. */
export const editorArgument = (request: PluginOpenFile, withLine: boolean): string =>
  withLine && request.line !== undefined ? `${request.path}:${request.line}` : request.path;

/**
 * Shows a workspace file in the editor pane when a package asks (its Open button): the runtime
 * forwards the request, this runs the pane action the person's own `/nvim` uses.
 */
export function pluginEditorFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "plugin-editor",
    install({ actions, config }) {
      return (
        deps.control.onPluginOpenFile?.((request) => {
          const settings = config.get().pluginEditor;
          if (!settings.enabled) return;
          void actions.run(PANES_NVIM, editorArgument(request, settings.line));
        }) ?? (() => undefined)
      );
    },
  };
}
