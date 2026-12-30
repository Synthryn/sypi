import { Fragment, type ReactElement, type ReactNode } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { usePrinted } from "../../shell/graphics.tsx";
import { selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";

export interface RowsProps {
  readonly client: ClientStore;
  readonly sessionId: string;
  /** Key under which the session remembers how many rows of this body are shown. */
  readonly stateKey: string;
  readonly lines: readonly string[];
  /** Keep the end instead of the start (command output: the tail is what matters). */
  readonly tail?: boolean;
  /** Rows shown before "show more"; `tools.bodyRows` when absent. */
  readonly limit?: number | undefined;
  readonly render: (text: string) => ReactNode;
}

const CHUNK_ROWS = 200;
/** Rows one "show more" adds: laying out a very long output at once stalls the app. */
export const STEP_ROWS = 500;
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

/** What a body printed into the scrollback says in place of its button. */
export function PrintedMore({ hidden }: { readonly hidden: number }): ReactElement | null {
  const { config } = useEnvironment();
  if (hidden === 0) return null;
  return (
    <span className="text-subtle">
      {config.tools.printedMoreLabel.replace("{n}", String(hidden))}
    </span>
  );
}

/** At most `tools.bodyRows` rows, with a button to show more in steps and one to shorten again. */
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
  const printed = usePrinted() !== undefined;
  const opened = useStore(client, (s) => selectSessionUi(s, sessionId).shownRows[stateKey]);
  if (lines.length === 0) return <></>;
  const max = limit ?? t.bodyRows;
  const count = Math.max(max, opened ?? 0);
  const hidden = Math.max(0, lines.length - count);
  const shown = hidden === 0 ? lines : tail ? lines.slice(hidden) : lines.slice(0, count);
  const button = (label: string, rows: number | undefined): ReactElement => (
    <Button
      label={label}
      variant="quiet"
      size="compact"
      iconOnly={false}
      className="self-start text-primary"
      onPress={() => client.setShownRows(sessionId, stateKey, rows)}
    />
  );
  const step = Math.min(STEP_ROWS, hidden);
  const toggle = printed ? (
    <PrintedMore hidden={hidden} />
  ) : lines.length > max ? (
    <div className="flex flex-row flex-wrap gap-2">
      {hidden > 0 && button(t.moreLabel.replace("{n}", String(step)), count + step)}
      {count > max && button(t.lessLabel, undefined)}
    </div>
  ) : null;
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
