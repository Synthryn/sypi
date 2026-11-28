import type { SypiConfig } from "../../config/schema.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { postNotice } from "../../state/notice.ts";
import { fill } from "../session-commands/model.ts";
import type { ResolvedItem } from "./registry.ts";

/** Runs a menu item; one that fails (throws or rejects) says why in the transcript. Resolves when it is done. */
export async function runItem(
  client: ClientStore,
  config: SypiConfig,
  item: ResolvedItem,
): Promise<void> {
  try {
    await item.run();
  } catch (error) {
    postNotice(
      client,
      fill(config.contextMenu.failed, {
        item: item.label,
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}
