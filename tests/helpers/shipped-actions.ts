import { defaultMeta } from "../../apps/sypi/src/actions/defaults.ts";
import {
  createActionRegistry,
  type ActionContext,
  type ActionMeta,
  type ActionRegistry,
} from "../../apps/sypi/src/actions/registry.ts";
import { bundledActions } from "../../apps/sypi/src/client-extensions/modules.ts";
import { defaultConfig } from "../../apps/sypi/src/config/schema.ts";

const shippedKeys = defaultConfig("").keys;
const shipped = new Map<string, ActionMeta>(
  [...defaultMeta(shippedKeys), ...bundledActions(shippedKeys)].map((meta) => [meta.id, meta]),
);

/**
 * A registry for mounting features alone. The app declares every shipped action before a feature
 * provides one, so a feature names only what is new; here a provided shipped action brings its
 * declaration along, without filling the palette with the ones no test installs.
 */
export function shippedActionRegistry(getContext?: () => ActionContext): ActionRegistry {
  const registry = createActionRegistry(getContext);
  return {
    ...registry,
    provide(action) {
      const meta = shipped.get(action.id);
      if (meta === undefined || registry.get(action.id) !== undefined)
        return registry.provide(action);
      return registry.provide({ ...meta, ...action });
    },
  };
}
