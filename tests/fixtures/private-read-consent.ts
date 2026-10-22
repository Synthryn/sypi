import { realpathSync } from "node:fs";
import { join } from "node:path";
import { createGrantService } from "../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../packages/runtime/src/storage/journal.ts";

/** Trusted fixture setup confirms read authority without granting edits or commands. */
export async function confirmReadConsent(
  stateDirectory: string,
  workspaceDirectory: string,
  profileId: string,
): Promise<void> {
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  try {
    const service = createGrantService({
      store: journal.grants,
      workspaceId: realpathSync(workspaceDirectory),
      notify: () => {},
    });
    const offer = await service.starterOffer(profileId, "Review");
    await service.confirmStarter(offer);
  } finally {
    await journal.close();
  }
}
