import type { RuntimeControl } from "../../runtime/control.ts";
import { postNotice } from "../../state/notice.ts";
import { fill } from "../todos/model.ts";
import type { Feature } from "../feature.ts";
import { showToast } from "../toasts/hub.ts";

/**
 * Says so in the transcript (and in a toast) when a plugin command the runtime accepted then
 * failed or was refused, so a command that changed nothing is never mistaken for an unchanged
 * panel. The wording is the `switching.pluginFailed` setting.
 */
export function pluginNoticesFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "plugin-notices",
    install({ client, config, app }) {
      const stop = deps.control.onPluginFailure?.((failure) => {
        const message = fill(config.get().switching.pluginFailed, { ...failure });
        postNotice(client, message);
        showToast(app, {
          tone: "danger",
          text: fill(config.get().toasts.pluginFailed, { message }),
        });
      });
      return () => stop?.();
    },
  };
}
