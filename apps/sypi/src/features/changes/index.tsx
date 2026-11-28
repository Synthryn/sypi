import type { Registration } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import { CHANGES_REVIEW_OPEN } from "../changes-review/index.tsx";
import { fill } from "../session-commands/model.ts";
import { sameChanges, selectChanges, totalsOf, type FileChange } from "./model.ts";
import { ChangesList } from "./view.tsx";

/**
 * Files the agent changed: a status line segment with the totals and a right-sidebar module
 * listing each file with its added and removed lines, both from the finished edit calls.
 */
export const changes: Feature = {
  id: "changes",
  install({ slots, client, config, actions }) {
    const review = (path?: string): void => {
      if (actions.get(CHANGES_REVIEW_OPEN) !== undefined)
        void actions.run(CHANGES_REVIEW_OPEN, path);
    };
    let latest: readonly FileChange[] = selectChanges(client.get());
    // A fresh function per change: the status line draws again only when its slots change.
    const segment = (): SegmentRender => {
      const totals = latest;
      return ({ config: current }) =>
        totals.length === 0 || current.changes.segment === ""
          ? null
          : fill(current.changes.segment, totalsOf(totals));
    };
    const bar = slots.register({
      slot: "statusline.segment.changes",
      owner: "changes",
      op: { kind: "add" },
      render: segment() as never,
    });
    let offered: Registration | undefined;
    const sync = (): void => {
      const next = selectChanges(client.get());
      // The status line draws segments again when its slots change, so new totals are announced that way.
      if (!sameChanges(next, latest)) {
        latest = next;
        if (bar.ok) bar.registration.update(segment() as never);
      }
      const want = config.get().changes.inSidebar && latest.length > 0;
      if (want && offered?.active !== true) {
        const result = slots.register({
          slot: "sidebar.right",
          owner: "changes",
          op: { kind: "add" },
          render: () => <ChangesList client={client} review={review} />,
        });
        offered = result.ok ? result.registration : undefined;
      } else if (!want) {
        offered?.dispose();
        offered = undefined;
      }
    };
    sync();
    const stops = [client.subscribe(sync), config.subscribe(sync)];
    return () => {
      for (const stop of stops) stop();
      offered?.dispose();
      if (bar.ok) bar.registration.dispose();
    };
  },
};
