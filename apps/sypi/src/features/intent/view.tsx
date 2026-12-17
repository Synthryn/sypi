import { useState, type ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { gap, px, type Cols } from "../../ui/space.ts";
import { useTranscriptLayout } from "../../ui/transcript-layout.ts";
import { useTicker } from "../ticker.ts";
import { formatElapsed, intentText, sameIntent, selectIntent } from "./model.ts";
import { probes } from "../statusline/probes.ts";

/**
 * One line above the composer: what the agent is doing now; nothing when idle. `zen` drops the
 * extra indent and adds how long the run has been going.
 */
export function IntentLine({
  client,
  zen = false,
}: {
  readonly client: ClientStore;
  readonly zen?: boolean;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const mode = useUiMode();
  const { touch, page } = useMetrics();
  const layout = useTranscriptLayout();
  const model = useStore(client, selectIntent, sameIntent);
  const timing = useStore(probes.readings, (all) => all.timing);
  const { spinner, spinnerMs } = config.intent;
  const { reduceMotion, smoothElapsed, tickMs, waitingTickMs } = config.progress;
  const active = model !== undefined && !reduceMotion;
  // While an approval is open the tool is paused on the person: a slow clock keeps a remote screen quiet.
  const waiting = model?.waiting === true;
  const frame = useTicker(active && spinner.length > 1, waiting ? waitingTickMs : spinnerMs);
  // The runtime reports a tool's time in steps; between them the counter runs on this clock.
  const smooth = active && smoothElapsed && model.tool !== undefined;
  const step = waiting ? waitingTickMs : tickMs;
  useTicker(smooth || (zen && active), step);
  const [seen, setSeen] = useState({ elapsedMs: -1, at: 0 });
  // Re-stamped during render, so the counter restarts from the step in this very render.
  if (model !== undefined && seen.elapsedMs !== model.elapsedMs) {
    setSeen({ elapsedMs: model.elapsedMs, at: Date.now() });
  }
  if (!config.intent.enabled || model === undefined) return null;
  const run = smooth ? Math.floor((Date.now() - seen.at) / step) * step : 0;
  // Paused on the person, the full row only says the run is alive; the approval card says what for.
  // Zen reads the pause as a plain line under the card; the minimal screen leaves it to the card.
  if (zen && waiting && mode === "minimal") return null;
  const plain = waiting;
  const quiet = zen && waiting;
  const glyph = spinner.length === 0 || quiet ? "" : (spinner[frame % spinner.length] ?? "");
  const turn =
    zen && !waiting && timing !== undefined && timing.end === null
      ? ` \u00b7 ${formatElapsed(Date.now() - timing.start, config.intent)}`
      : "";
  // One row: what is happening, and at the right how to stop it (a phone has the Stop button).
  return (
    <div
      className={`flex flex-row items-center ${zen ? `w-full self-center ${quiet ? "pt-row-1 pl-col-4 pr-col-2" : "px-col-2"}` : px((page + 2) as Cols)} ${gap(1)} ${theme.typography.chrome} text-subtle`}
      style={zen ? { maxWidth: `${layout.columnWidth}ch` } : undefined}
    >
      {glyph !== "" && <span className="shrink-0 text-accent">{glyph}</span>}
      <span className="flex-1 min-w-0 truncate whitespace-pre">
        {quiet
          ? config.approvals.waiting
          : plain
            ? config.intent.working
            : intentText({ ...model, elapsedMs: model.elapsedMs + run }, config.intent)}
        {turn}
      </span>
      {!touch && !plain && (
        <span className={`shrink-0 ${theme.typography.footnote}`}>{config.runControl.stop}</span>
      )}
    </div>
  );
}
