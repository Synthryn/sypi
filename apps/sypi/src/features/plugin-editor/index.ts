import type { PluginOpenFile, RuntimeControl } from "../../runtime/control.ts";
import { fill } from "../../text/template.ts";
import type { Feature } from "../feature.ts";
import { showToast } from "../toasts/hub.ts";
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
    install({ actions, app, config }) {
      return (
        deps.control.onPluginOpenFile?.((request) => {
          const settings = config.get().pluginEditor;
          if (!settings.enabled) return;
          void (async () => {
            // The editor pane belongs to the panes package, which may be off.
            const result =
              actions.get(PANES_NVIM) === undefined
                ? ({ ok: false, reason: config.get().contextMenu.noEditor } as const)
                : await actions.run(PANES_NVIM, editorArgument(request, settings.line));
            if (!result.ok) {
              showToast(app, {
                tone: "danger",
                text: fill(config.get().toasts.pluginFailed, { message: result.reason }),
              });
            }
          })();
        }) ?? (() => undefined)
      );
    },
  };
}
