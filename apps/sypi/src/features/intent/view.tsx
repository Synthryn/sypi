import { useEffect, useState, type ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { intentText, sameIntent, selectIntent } from "./model.ts";

/** One line above the composer: what the agent is doing now; nothing when idle. */
export function IntentLine({ client }: { readonly client: ClientStore }): ReactElement | null {
  const { theme, config } = useEnvironment();
  const model = useStore(client, selectIntent, sameIntent);
  const [frame, setFrame] = useState(0);
  const { spinner, spinnerMs } = config.intent;
  const active = model !== undefined && spinner.length > 1;
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setFrame((current) => current + 1), spinnerMs);
    return () => clearInterval(timer);
  }, [active, spinnerMs]);
  if (!config.intent.enabled || model === undefined) return null;
  const glyph = spinner.length === 0 ? "" : `${spinner[frame % spinner.length]} `;
  return (
    <div className={`flex flex-row px-2 ${theme.typography.chrome} text-subtle`}>
      <span className="text-accent">{glyph}</span>
      <span>{intentText(model, config.intent)}</span>
    </div>
  );
}
