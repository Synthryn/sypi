import { useRef, useSyncExternalStore } from "react";
import { useSlots } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useHostFacts } from "./host-facts.ts";
import type { StatuslineConfig } from "../../config/domains/statusline.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { UiMode } from "../../slots/registry.ts";
import { fitSegments, keepingOverHost, type Placed, type SegmentTone } from "./layout.ts";
import { separatorOf } from "./placement.ts";
import { probes, useProbes } from "./probes.ts";
import { latestRun, workspaceLabel, type SegmentData, type SegmentRender } from "./segments.ts";
import { useConnection } from "./connection.ts";
import { useMinuteTick } from "./minute.ts";
import { useSecondTick } from "./second.ts";

/** One segment as a one-row bar draws it: its text and the tone or `#rrggbb` it asks for. */
export type Part = Pick<Placed, "id" | "text" | "tone" | "color" | "fill" | "meter" | "pill">;

/** The segments that fit a row, by region, and what joins them: what every one-row statusline draws. */
export interface StatusParts {
  readonly left: readonly Part[];
  readonly center: readonly Part[];
  readonly right: readonly Part[];
  readonly separator: string;
  /** `rule`: a line is drawn across the gap between the left group and the rest. */
  readonly gap: "blank" | "rule";
}

/**
 * The statusline settings resolved into the segments a one-row bar shows: the left, centre and
 * right lists (the narrow lists below `narrowBelow`), packages' own segments placed by `unlisted`,
 * icons and tones applied, and the lowest-priority segment dropped until the three groups fit
 * `room` cells. The zen band and the minimal CLI row both draw this, so a setting changes both.
 * `mode` is the interface asking, which segments may render differently for.
 */
export function useStatusParts(
  app: AppStore,
  client: ClientStore,
  room: number,
  mode: UiMode,
  /** The settings to draw when they are not the config's: the editor previews staged values. */
  settings?: StatuslineConfig,
): StatusParts {
  const { theme, config } = useEnvironment();
  const slots = useSlots();
  // Segments such as the change totals are republished as they change.
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("statusline"),
  );
  const appState = useStore(app, (state) => state);
  const run = useStore(client, latestRun);
  const sessionId = useStore(client, (state) => state.activeSessionId);
  const host = useHostFacts();
  const readings = useStore(probes.readings, (all) => all);
  const owner = useRef(Symbol(`statusline.${mode}`)).current;
  const sc = settings ?? config.statusline;
  useSecondTick(sc);
  // Without this a clock, or a load, battery or cost reading, never moves on a one-row bar.
  const listed = [sc.left, sc.center, sc.right, sc.narrowLeft, sc.narrowCenter, sc.narrowRight]
    .flat()
    .join(",");
  const tick = useMinuteTick(/\b(clock|focus|load|battery|elapsed)\b/u.test(listed));
  useProbes(owner, listed, tick);
  const data: SegmentData = {
    app: appState,
    sessionId,
    run,
    host,
    theme,
    config,
    now: Date.now(),
    readings,
  };
  const narrow =
    room < sc.narrowBelow &&
    sc.narrowLeft.length + sc.narrowCenter.length + sc.narrowRight.length > 0;
  const lists = narrow
    ? [sc.narrowLeft, sc.narrowCenter, sc.narrowRight]
    : [sc.left, sc.center, sc.right];
  // Segments only a package adds: placed by `unlisted`, as Full does; a Full-only one resolves to nothing here.
  const named = lists.flat();
  const extra = sc.pluginStatus
    ? slots
        .contributedUnder("statusline.segment.")
        .map((slot) => slot.slice("statusline.segment.".length))
        .filter((id) => !named.includes(id))
    : [];
  const [left = [], center = [], right = []] = lists;
  const placed =
    sc.unlisted === "left"
      ? [[...extra, ...left], center, right]
      : sc.unlisted === "right"
        ? [left, center, [...right, ...extra]]
        : [left, center, right];
  // A chip is its text between a cell of padding each side, with a cell between chips.
  const separator = sc.chips
    ? "   "
    : separatorOf(sc.separatorStyle, sc.separator, config.appearance.ascii);
  const build = (ids: readonly string[]): Part[] =>
    ids.flatMap((id) => {
      const icon = sc.segmentIcons[id];
      const own = sc.segmentTones[id];
      const fill = sc.segmentFills[id];
      const percent = appState.context?.percent;
      // Minimal draws the context as a meter and the model on a pill; the others spell them out.
      const meter = mode === "minimal" && id === "context" && typeof percent === "number";
      const text = (value: string): Part => ({
        id,
        text: meter ? `${percent}%` : `${icon === undefined ? "" : `${icon} `}${value}`,
        ...(meter ? { meter: percent } : {}),
        ...(mode === "minimal" && id === "model" ? { pill: true } : {}),
        ...(fill === undefined ? {} : { fill }),
        ...(own === undefined
          ? {}
          : own.startsWith("#")
            ? { color: own }
            : { tone: own as SegmentTone }),
      });
      if (id === "workspace") {
        if (appState.runtime === undefined) return [];
        return [text(workspaceLabel(appState.runtime.workspace, sc))];
      }
      return slots
        .resolve(`statusline.segment.${id}`, mode)
        .map((item) => (item.render as SegmentRender)(data))
        .flatMap((part) => {
          const value = typeof part === "object" && part !== null ? part.text : part;
          if (typeof value !== "string" || value === "") return [];
          // A tone the segment itself reports (a dirty branch, notifications on) unless the config picked one.
          const made = text(value);
          return [
            own === undefined &&
            sc.tones &&
            typeof part === "object" &&
            part !== null &&
            part.tone !== undefined
              ? { ...made, tone: part.tone }
              : made,
          ];
        });
    });
  const connection = useConnection(client, room < sc.narrowBelow, settings !== undefined);
  const budget = Math.max(1, room - (sc.chips ? 4 : 0));
  const [fl = [], fc = [], fr = []] = keepingOverHost<Part>(
    placed.map((ids, at) => (at === 0 ? [...connection, ...build(ids)] : build(ids))),
    (all) => fitSegments(all, sc.priority, separator, budget, true),
    sc.hostJoin,
    sc.ellipsis,
  );
  return { left: fl, center: fc, right: fr, separator, gap: sc.gap };
}
