import type { RuntimeControl } from "../../runtime/control.ts";
import { fill } from "../../text/template.ts";
import type { Feature } from "../feature.ts";
import { showToast } from "../toasts/hub.ts";

/**
 * Says what this window's answer to the folder permission prompt did: a plugin given permission
 * now works in every folder; one not allowed stays off outside the folder it has permission in,
 * and the Plugins page can still give it permission.
 */
export function pluginPermissionFeature(deps: {
  readonly control: Pick<RuntimeControl, "onPluginPermission">;
}): Feature {
  return {
    id: "plugin-permission",
    install({ config, app }) {
      const stop = deps.control.onPluginPermission?.(({ name, folder, choice }) => {
        const ops = config.get().extensionOps;
        const allowed = choice === "allow";
        const text = fill(allowed ? ops.permissionAllowedToast : ops.permissionRefusedToast, {
          name,
          folder,
        });
        if (text !== "")
          showToast(app, { tone: allowed ? "success" : "info", source: "plugin", text });
      });
      return () => stop?.();
    },
  };
}
