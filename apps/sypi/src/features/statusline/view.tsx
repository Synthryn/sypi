import { useSyncExternalStore, type ReactElement } from "react";
import { detectEnvironment, useEnvironment as useTerminal, useRenderContext } from "sytui";
import { useSlots } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fitSegments, type Placed } from "./layout.ts";
import { latestRun, type SegmentData, type SegmentRender } from "./segments.ts";
import { useNow } from "../subscription/clock.ts";

/** Cells the bar's own horizontal padding (`px-2`) takes. */
const PADDING = 4;

/** ssh / multiplexer facts. A tree mounted without a SyTUI app (unit tests) falls back to the process variables. */
function useHost(): string[] {
  let terminal;
  try {
    terminal = useTerminal();
  } catch {
    terminal = detectEnvironment();
  }
  const host: string[] = [];
  if (terminal.ssh.value) host.push("ssh");
  if (terminal.multiplexer.value !== null) host.push(terminal.multiplexer.value);
  return host;
}

export function StatusLine({
  app,
  client,
}: {
  readonly app: AppStore;
  readonly client: ClientStore;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const slots = useSlots();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("statusline"),
  );
  const appState = useStore(app, (state) => state);
  const run = useStore(client, latestRun);
  const { viewport } = useRenderContext();
  const host = useHost();
  const now = useNow((appState.subscription?.length ?? 0) > 0, config.subscription.tickMs);
  const data: SegmentData = { app: appState, run, host, theme, config, now };
  const place = (id: string): Placed | undefined => {
    const parts = slots
      .resolve(`statusline.segment.${id}`)
      .map((item) => (item.render as SegmentRender)(data))
      .filter((part): part is string => typeof part === "string" && part !== "");
    return parts.length === 0 ? undefined : { id, text: parts.join(" ") };
  };
  const group = (ids: readonly string[]): Placed[] =>
    ids.map(place).filter((item): item is Placed => item !== undefined);

  const { separator, priority } = config.statusline;
  const fit = fitSegments(
    group(config.statusline.left),
    group(config.statusline.right),
    priority,
    separator,
    viewport.columns - PADDING,
  );
  const join = (items: readonly Placed[]): string => items.map((item) => item.text).join(separator);
  return (
    <div className={`flex flex-row bg-surface px-2 ${theme.typography.chrome} text-muted`}>
      <span>{join(fit.left)}</span>
      <div className="flex-1" />
      <span>{join(fit.right)}</span>
    </div>
  );
}
