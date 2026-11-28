import { useRef, type ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useTicker } from "../ticker.ts";
import { intentText, sameIntent, selectIntent } from "./model.ts";

/** One line above the composer: what the agent is doing now; nothing when idle. */
export function IntentLine({ client }: { readonly client: ClientStore }): ReactElement | null {
  const { theme, config } = useEnvironment();
  const model = useStore(client, selectIntent, sameIntent);
  const { spinner, spinnerMs } = config.intent;
  const { reduceMotion, smoothElapsed, tickMs } = config.progress;
  const active = model !== undefined && !reduceMotion;
  const frame = useTicker(active && spinner.length > 1, spinnerMs);
  // The runtime reports a tool's time in steps; between them the counter runs on this clock.
  const smooth = active && smoothElapsed && model.tool !== undefined;
  useTicker(smooth, tickMs);
  const seen = useRef({ elapsedMs: -1, at: 0 });
  if (model !== undefined && seen.current.elapsedMs !== model.elapsedMs) {
    seen.current = { elapsedMs: model.elapsedMs, at: Date.now() };
  }
  if (!config.intent.enabled || model === undefined) return null;
  const run = smooth ? Math.floor((Date.now() - seen.current.at) / 100) * 100 : 0;
  const glyph = spinner.length === 0 ? "" : `${spinner[frame % spinner.length]} `;
  return (
    <div className={`flex flex-row px-2 ${theme.typography.chrome} text-subtle`}>
      <span className="text-accent">{glyph}</span>
      <span>{intentText({ ...model, elapsedMs: model.elapsedMs + run }, config.intent)}</span>
    </div>
  );
}
