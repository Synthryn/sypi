import type { RuntimeControl } from "../../runtime/control.ts";
import { postNotice } from "../../state/notice.ts";
import type { Feature } from "../feature.ts";
import { showToast } from "../toasts/hub.ts";
import { fill } from "../../text/template.ts";

/**
 * Says so in the transcript (and in a toast) when a plugin command the person ran was accepted
 * by the runtime, then failed or was refused, so a command that changed nothing is never mistaken
 * for an unchanged panel. The wording is the `switching.pluginFailed` setting.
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
