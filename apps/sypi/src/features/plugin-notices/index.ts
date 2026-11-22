import type { RuntimeControl } from "../../runtime/control.ts";
import { postNotice } from "../../state/notice.ts";
import { fill } from "../todos/model.ts";
import type { Feature } from "../feature.ts";

/**
 * Says so in the transcript when a plugin command the runtime accepted then failed or was refused,
 * so a command that changed nothing is never mistaken for an unchanged panel. The wording is the
 * `switching.pluginFailed` setting.
 */
export function pluginNoticesFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "plugin-notices",
    install({ client, config }) {
      const stop = deps.control.onPluginFailure?.((failure) =>
        postNotice(client, fill(config.get().switching.pluginFailed, { ...failure })),
      );
      return () => stop?.();
    },
  };
}
