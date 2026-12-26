import type { SypiConfig } from "../config/schema.ts";
import type { Store } from "../state/create-store.ts";
import type { ExtensionsOptions } from "./extensions-peer.ts";

/** The extension options read from settings when an action runs, so a changed setting applies without reconnecting. */
export function extensionOptions(
  configStore: Store<SypiConfig>,
): Omit<ExtensionsOptions, "checkout"> {
  return {
    interactive: true,
    policy: () => {
      const { enableScope, settleMode, purgeOnRemove } = configStore.get().extensions;
      return { enableScope, settleMode, purgeOnRemove };
    },
    autoApprove: () => configStore.get().subagents.spawn.autoApprove,
  };
}
