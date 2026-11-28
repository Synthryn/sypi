import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import { REVERT_ROLE, createReview } from "./review.ts";
import { providerOf } from "../plugin-views/roles.ts";
import { ReviewView } from "./view.tsx";

export const CHANGES_REVIEW_OPEN = "changes.review";

/**
 * The Review changes page: every file the session's edits changed with a diff per change, and per
 * change keep, revert, copy, open in the editor and ask the agent to rework it. `argument` names
 * the file to start on. Reverting runs the command of whichever installed package fills the
 * `hunk-revert` role, so the file write asks for approval like any other.
 */
export function changesReviewFeature(deps: {
  readonly control: Pick<RuntimeControl, "onPluginFailure" | "onPluginDone">;
}): Feature {
  return {
    id: "changes-review",
    install({ slots, client, actions, config }) {
      const review = createReview({ client, actions, config });
      const unbind = bindPage(slots, "changes-review", review.state, () => (
        <ReviewView review={review} client={client} />
      ));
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
      const stopFailures = deps.control.onPluginFailure?.((failure) => {
        const provider = providerOf(REVERT_ROLE);
        if (failure.package === provider?.package && failure.command === provider.command)
          review.revertFailed(failure.reason);
      });
      const stopDone = deps.control.onPluginDone?.((done) => {
        const provider = providerOf(REVERT_ROLE);
        if (done.package === provider?.package && done.command === provider.command)
          review.revertDone();
      });
      const stopConfig = config.subscribe(() => {
        if (!config.get().changesReview.enabled) review.close();
      });
      return () => {
        stopConfig();
        stopFailures?.();
        stopDone?.();
        undo();
        unbind();
      };
    },
  };
}
