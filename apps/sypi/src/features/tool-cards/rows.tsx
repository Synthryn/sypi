import { Fragment, type ReactElement, type ReactNode } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";

export interface RowsProps {
  readonly client: ClientStore;
  readonly sessionId: string;
  /** Key under which the session remembers that this body is shown in full. */
  readonly stateKey: string;
  readonly lines: readonly string[];
  /** Keep the end instead of the start (command output: the tail is what matters). */
  readonly tail?: boolean;
  /** Rows shown before "show more"; `tools.bodyRows` when absent. */
  readonly limit?: number | undefined;
  readonly render: (text: string) => ReactNode;
}

const CHUNK_ROWS = 200;
const CHUNK_BYTES = 8 * 1024;

/**
 * One text element holds at most 64 KiB, and all text painted in one frame shares a limit of the
 * same size, so a long body is drawn as many small elements.
 */
function chunks(lines: readonly string[]): string[] {
  const out: string[] = [];
  let part: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    const size = Buffer.byteLength(line) + 1;
    if (part.length > 0 && (part.length === CHUNK_ROWS || bytes + size > CHUNK_BYTES)) {
      out.push(part.join("\n"));
      part = [];
      bytes = 0;
    }
    part.push(line);
    bytes += size;
  }
  out.push(part.join("\n"));
  return out;
}

/** At most `tools.bodyRows` rows, with a button to show every row and one to shorten again. */
export function Rows({
  client,
  sessionId,
  stateKey,
  lines,
  tail = false,
  limit,
  render,
}: RowsProps): ReactElement {
  const { config } = useEnvironment();
  const t = config.tools;
  const all = useStore(client, (s) => stateKey in selectSessionUi(s, sessionId).expanded);
  if (lines.length === 0) return <></>;
  const max = limit ?? t.bodyRows;
  const hidden = Math.max(0, lines.length - max);
  const shown = all || hidden === 0 ? lines : tail ? lines.slice(hidden) : lines.slice(0, max);
  const toggle =
    hidden === 0 ? null : (
      <Button
        label={all ? t.lessLabel : t.moreLabel.replace("{n}", String(hidden))}
        variant="quiet"
        size="compact"
        iconOnly={false}
        className="self-start text-accent"
        onPress={() => client.toggleExpanded(sessionId, stateKey)}
      />
    );
  return (
    <div className="flex flex-col">
      {tail && toggle}
      {chunks(shown).map((chunk, at) => (
        <Fragment key={at}>{render(chunk)}</Fragment>
      ))}
      {!tail && toggle}
    </div>
  );
}
