import { join } from "node:path";
import type { Feature } from "../feature.ts";
import { fileStorage } from "../ledger/file-storage.ts";
import { bindPage } from "../page.ts";
import { createReview } from "./review.ts";
import { ReviewView } from "./view.tsx";

export const CHANGES_REVIEW_OPEN = "changes.review";

/**
 * The Review changes page: every file the session's edits changed with a diff per change, and per
 * change keep, revert, copy, open in the editor and ask the agent to rework it. `argument` names
 * the file to start on. Reverting writes the file only on a second press that confirms the first,
 * and only while the file still holds the change exactly once.
 */
export function changesReviewFeature(deps: { readonly home?: string } = {}): Feature {
  return {
    id: "changes-review",
    install({ slots, client, actions, config, app }) {
      const review = createReview({
        client,
        actions,
        config,
        workspace: () => app.get().runtime?.workspace ?? process.cwd(),
        ...(deps.home === undefined
          ? {}
          : { storage: fileStorage(join(deps.home, "changes-review.json")) }),
      });
      const unbind = bindPage(
        slots,
        "changes-review",
        review.state,
        () => <ReviewView review={review} client={client} />,
        () => review.close(),
      );
      const undo = actions.provide({
        id: CHANGES_REVIEW_OPEN,
        title: "Review changes",
        slash: ["changes"],
        run(argument) {
          if (!config.get().changesReview.enabled)
            return { ok: false, reason: "The review page is turned off in settings." };
          const path = argument?.trim();
          review.open(path === undefined || path === "" ? undefined : path);
          return undefined;
        },
      });
      const stopConfig = config.subscribe(() => {
        if (!config.get().changesReview.enabled) review.close();
      });
      return () => {
        stopConfig();
        undo();
        unbind();
      };
    },
  };
}
