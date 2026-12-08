import { useEffect, useRef, useSyncExternalStore, type ReactElement } from "react";
import { homedir } from "node:os";
import { useRenderContext } from "sytui";
import { useSlots } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { graphemes } from "../../text/graphemes.ts";
import { probes } from "./probes.ts";
import { latestRun, type SegmentData, type SegmentRender } from "./segments.ts";

const SEPARATOR = " \u00b7 ";
/** Left to right; the room a narrow window lacks is taken from the right end first. */
const ORDER = ["model", "workspace", "git", "changes", "context"] as const;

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
  const texts = ORDER.flatMap((id) => {
    if (id === "workspace") {
      return appState.runtime === undefined ? [] : [homeShort(appState.runtime.workspace)];
    }
    return slots
      .resolve(`statusline.segment.${id}`, "minimal")
      .map((item) => (item.render as SegmentRender)(data))
      .map((part) => (typeof part === "object" && part !== null ? part.text : part))
      .filter((text): text is string => typeof text === "string" && text !== "");
  });
  // One cell in from each edge: the shell's padding takes two columns.
  const room = Math.max(1, columns - 2);
  const kept = [...texts];
  while (kept.length > 1 && graphemes(kept.join(SEPARATOR)).length > room) kept.pop();
  return (
    <div className={`flex flex-row ${theme.typography.chrome} text-subtle`}>
      <span className="truncate whitespace-pre">{kept.join(SEPARATOR)}</span>
    </div>
  );
}
