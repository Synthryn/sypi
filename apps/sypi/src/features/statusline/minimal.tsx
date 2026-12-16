import { useEffect, useRef, useSyncExternalStore, type ReactElement } from "react";
import { homedir } from "node:os";
import { useRenderContext } from "sytui";
import { useSlots } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { probes } from "./probes.ts";
import { latestRun, shortenPath, type SegmentData, type SegmentRender } from "./segments.ts";
import { fitSegments, type Placed, type SegmentTone } from "./layout.ts";
import { separatorOf } from "./placement.ts";
import { TEXT } from "./tones.ts";

type Part = Pick<Placed, "id" | "text" | "tone" | "color">;

/** `/Users/me/work` as `~/work`. */
const homeShort = (path: string, home = homedir()): string =>
  path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

/**
 * Minimal's one status row: model and effort, folder, git branch and changes, context use, in quiet
 * text. Each segment is the one the Full bar draws; the row keeps as many from the left as fit.
 */
export function MinimalStatusLine({
  app,
  client,
}: {
  readonly app: AppStore;
  readonly client: ClientStore;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const slots = useSlots();
  // Segments such as the change totals are republished as they change.
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("statusline"),
  );
  const appState = useStore(app, (state) => state);
  const run = useStore(client, latestRun);
  const readings = useStore(probes.readings, (all) => all);
  const owner = useRef(Symbol("statusline.minimal")).current;
  const { columns } = useRenderContext().viewport;
  useEffect(() => {
    probes.show(owner, ["git"]);
    return () => probes.show(owner, []);
  }, [owner]);
  const data: SegmentData = {
    app: appState,
    run,
    host: [],
    theme,
    config,
    now: Date.now(),
    readings,
  };
  const sc = config.statusline;
  const { minimalSegments } = sc;
  const follow = minimalSegments.length === 0;
  const narrow =
    follow &&
    columns < sc.narrowBelow &&
    sc.narrowLeft.length + sc.narrowCenter.length + sc.narrowRight.length > 0;
  const lists = narrow
    ? [sc.narrowLeft, sc.narrowCenter, sc.narrowRight]
    : [sc.left, sc.center, sc.right];
  const named = follow ? lists.flat() : minimalSegments;
  // Segments only a package adds: placed by `unlisted`, as Full does; a Full-only one resolves to nothing here.
  const extra = slots
    .contributedUnder("statusline.segment.")
    .map((slot) => slot.slice("statusline.segment.".length))
    .filter((id) => !named.includes(id) && !lists.some((ids) => ids.includes(id)));
  const ids =
    sc.unlisted === "left"
      ? [...extra, ...named]
      : sc.unlisted === "right"
        ? [...named, ...extra]
        : named;
  // The row's own mark is padded one more space each side, as the mock draws it.
  const separator =
    sc.minimalSeparator !== ""
      ? ` ${sc.minimalSeparator} `
      : separatorOf(sc.separatorStyle, sc.separator, config.appearance.ascii);
  const parts = ids.flatMap((id) => {
    const icon = sc.segmentIcons[id];
    const own = sc.segmentTones[id];
    const text = (value: string): Part => ({
      id,
      text: `${icon === undefined ? "" : `${icon} `}${value}`,
      ...(own === undefined
        ? {}
        : own.startsWith("#")
          ? { color: own }
          : { tone: own as SegmentTone }),
    });
    if (id === "workspace") {
      if (appState.runtime === undefined) return [];
      const path = homeShort(appState.runtime.workspace);
      return [text(follow ? shortenPath(path, sc.workspaceMax, sc.ellipsis) : path)];
    }
    return slots
      .resolve(`statusline.segment.${id}`, "minimal")
      .map((item) => (item.render as SegmentRender)(data))
      .flatMap((part) => {
        const value = typeof part === "object" && part !== null ? part.text : part;
        if (typeof value !== "string" || value === "") return [];
        // A tone the segment itself reports (a dirty branch, notifications on) unless the config picked one.
        const made = text(value);
        return [
          own === undefined && typeof part === "object" && part !== null && part.tone !== undefined
            ? { ...made, tone: part.tone }
            : made,
        ];
      });
  });
  // The mockup band: two cells in from each edge. A narrow window drops the least important segment
  // first (never the model), keeping the configured order, then clips the one left.
  const room = Math.max(1, columns - 4);
  const kept = fitSegments([parts], sc.priority, separator, room)[0] ?? [];
  return (
    <div
      className={`flex flex-row px-col-2 ${sc.transparent ? "" : "bg-raised"} ${theme.typography.chrome} text-subtle`}
      style={sc.foreground === "" ? {} : { color: sc.foreground }}
    >
      {kept.some((part) => part.tone !== undefined || part.color !== undefined) ? (
        kept.map((part, at) => (
          <div key={part.id} className="flex flex-row min-w-0">
            {/* The separator keeps the row's own colour; only the segment takes its tone. */}
            {at > 0 && <span className="whitespace-pre">{separator}</span>}
            <span
              className={`truncate whitespace-pre ${part.tone === undefined ? "" : TEXT[part.tone]}`}
              style={part.color === undefined ? {} : { color: part.color }}
            >
              {part.text}
            </span>
          </div>
        ))
      ) : (
        <span className="truncate whitespace-pre">
          {kept.map((part) => part.text).join(separator)}
        </span>
      )}
    </div>
  );
}
