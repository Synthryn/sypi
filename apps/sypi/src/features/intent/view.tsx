import { useState, type ReactElement } from "react";
import type { IntentConfig } from "../../config/domains/intent.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { fill } from "../../text/template.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { gap, px, type Cols, HALF_PAD_BOTTOM } from "../../ui/space.ts";
import { useTranscriptLayout } from "../../ui/transcript-layout.ts";
import { useTicker } from "../ticker.ts";
import { useStopHint } from "../run-control/stop-hint.ts";
import { formatElapsed, intentText, sameIntent, selectIntent } from "./model.ts";
import { probes } from "../statusline/probes.ts";

/** The activity line while a question is open: what it waits for, and what waits behind it. */
function awaitingLine(intent: IntentConfig, queued: number): string {
  if (queued === 0) return intent.awaitingAnswer;
  const wait =
    queued === 1 ? intent.promptWaits : fill(intent.promptsWait, { count: String(queued) });
  return `${intent.awaitingAnswer} \u00b7 ${wait}`;
}

/**
 * One line above the composer: what the agent is doing now; nothing when idle. `zen` drops the
 * extra indent and adds how long the run has been going.
 */
export function IntentLine({
  client,
  app,
  zen = false,
}: {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly zen?: boolean;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const mode = useUiMode();
  const { touch, page } = useMetrics();
  const layout = useTranscriptLayout();
  const stopHint = useStopHint();
  const model = useStore(client, selectIntent, sameIntent);
  const timing = useStore(probes.readings, (all) => all.timing);
  const asked = useStore(app, (state) => state.compactionAsked);
  const queued = useStore(app, (state) => state.queuedPrompts ?? 0);
  const session = useStore(client, (state) => state.activeSessionId);
  const { spinner, spinnerMs } = config.intent;
  const { reduceMotion, smoothElapsed, tickMs, waitingTickMs } = config.progress;
  const active = model !== undefined && !reduceMotion;
  // While an approval is open the tool is paused on the person: a slow clock keeps a remote screen quiet.
  const waiting = model?.waiting === true;
  const frame = useTicker(active && spinner.length > 1, waiting ? waitingTickMs : spinnerMs);
  // The runtime reports a tool's time in steps; between them the counter runs on this clock.
  const smooth = active && smoothElapsed && model.tool !== undefined;
  const step = waiting ? waitingTickMs : tickMs;
  // The turn's clock sits here, on the last row: the reply header above the text holds still.
  const clocked = zen || (config.turns.duration && !reduceMotion);
  useTicker(smooth || (clocked && active), step);
  const [seen, setSeen] = useState({ elapsedMs: -1, at: 0 });
  // Re-stamped during render, so the counter restarts from the step in this very render.
  if (model !== undefined && seen.elapsedMs !== model.elapsedMs) {
    setSeen({ elapsedMs: model.elapsedMs, at: Date.now() });
  }
  if (!config.intent.enabled || model === undefined) return null;
  // The run is held on the person: no spinner, and Esc is not the way on.
  const asking = asked !== undefined && asked === session;
  const run = smooth ? Math.floor((Date.now() - seen.at) / step) * step : 0;
  // Paused on the person, the full row only says the run is alive; the approval card says what for.
  // Zen reads the pause as a plain line under the card; the minimal screen leaves it to the card.
  if (zen && waiting && mode === "minimal") return null;
  const plain = waiting;
  const quiet = zen && waiting;
  const glyph =
    spinner.length === 0 || quiet || asking ? "" : (spinner[frame % spinner.length] ?? "");
  const turn =
    clocked && !waiting && timing !== undefined && timing.end === null
      ? ` \u00b7 ${formatElapsed(Date.now() - timing.start, config.intent)}`
      : "";
  // One row: what is happening, and at the right how to stop it (a phone has the Stop button).
  return (
    <div
      className={`flex flex-row items-center w-full self-center ${zen ? (quiet ? "pt-row-1 pl-col-4 pr-col-2" : "px-col-2") : px((page + 2) as Cols)} ${HALF_PAD_BOTTOM} ${gap(1)} ${theme.typography.chrome} text-subtle`}
      style={{ maxWidth: `${layout.columnWidth}ch` }}
    >
      {glyph !== "" && <span className="shrink-0 text-primary">{glyph}</span>}
      <span className="flex-1 min-w-0 truncate whitespace-pre">
        {asking
          ? awaitingLine(config.intent, queued)
          : quiet
            ? config.approvals.waiting
            : plain
              ? config.intent.working
              : intentText({ ...model, elapsedMs: model.elapsedMs + run }, config.intent)}
        {!asking && turn}
      </span>
      {!touch && !plain && !asking && stopHint !== "" && (
        <span className={`shrink-0 ${theme.typography.footnote}`}>{stopHint}</span>
      )}
    </div>
  );
}
