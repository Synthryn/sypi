import { useSyncExternalStore } from "react";
import { useSlots } from "../../slots/slot.tsx";
import type { SlotRegistry, Registration } from "../../slots/registry.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Feature } from "../feature.ts";
import { probes } from "../statusline/probes.ts";
import { latestRun, type SegmentData, type SegmentRender } from "../statusline/segments.ts";
import { pillIds, pillsOf } from "./model.ts";

const PREFIX = "statusline.segment.";

/** The segments as the minimal status row resolves them: the winning render of each id. */
function segmentsOf(slots: SlotRegistry): { id: string; render: SegmentRender }[] {
  return pillIds(slots.contributedUnder(PREFIX).map((slot) => slot.slice(PREFIX.length))).flatMap(
    (id) =>
      slots
        .resolve(`${PREFIX}${id}`, "minimal")
        .map((item) => ({ id, render: item.render as SegmentRender })),
  );
}

function Pills({ app, client }: { readonly app: AppStore; readonly client: ClientStore }) {
  const { theme, config } = useEnvironment();
  const slots = useSlots();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("statusline"),
  );
  const appState = useStore(app, (state) => state);
  const run = useStore(client, latestRun);
  const sessionId = useStore(client, (state) => state.activeSessionId);
  const readings = useStore(probes.readings, (all) => all);
  const data: SegmentData = {
    app: appState,
    sessionId,
    run,
    host: [],
    theme,
    config,
    now: Date.now(),
    readings,
  };
  const pills = pillsOf(segmentsOf(slots), data);
  if (pills.length === 0) return null;
  return (
    <div className="flex flex-row gap-1 px-1 truncate text-subtle">
      {pills.map((pill) => (
        <span
          key={pill.id}
          className={`${theme.typography.chrome} whitespace-pre`}
        >{`[${pill.text}]`}</span>
      ))}
    </div>
  );
}

/**
 * Pills above the composer while `layout.dockPills` is on: one per status segment with something to
 * show (jobs, agents, todos, and any package's segment). They only read what the segments already
 * draw, and take no input.
 */
export function dockPillsFeature(): Feature {
  return {
    id: "dock-pills",
    install({ slots, app, client, config }) {
      let row: Registration | undefined;
      const sync = (): void => {
        if (config.get().dockPills && row?.active !== true) {
          const result = slots.register({
            slot: "session.pills",
            owner: "dock-pills",
            op: { kind: "add", placement: "before" },
            render: () => <Pills app={app} client={client} />,
          });
          row = result.ok ? result.registration : undefined;
        } else if (!config.get().dockPills) {
          row?.dispose();
          row = undefined;
        }
      };
      sync();
      const stop = config.subscribe(sync);
      return () => {
        stop();
        row?.dispose();
      };
    },
  };
}
