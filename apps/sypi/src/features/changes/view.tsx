import { testIdKey } from "../../ui/test-id.ts";
import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { PRESSED_ON_CARD } from "../../ui/surfaces.tsx";
import { Card } from "../ui.tsx";
import { sameChanges, selectChanges, totalsOf } from "./model.ts";
import { fill } from "../../text/template.ts";

/**
 * The sidebar module: every changed file with its added and removed lines, under a totals heading.
 * Pressing the heading or a file opens the review page (on that file) when one is offered.
 */
export function ChangesList({
  client,
  review,
}: {
  readonly client: ClientStore;
  readonly review: ((path?: string) => void) | undefined;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const changes = useStore(client, selectChanges, sameChanges);
  const metrics = useMetrics();
  // A full tap target on touch, one row on a desktop.
  const tall = `flex flex-row items-center min-h-[${metrics.touch ? metrics.buttonRows : 1}rem]`;
  if (changes.length === 0) return null;
  const text = config.changes;
  const shown = changes.slice(0, config.changes.maxRows);
  return (
    <div className={`flex flex-col px-1 ${theme.typography.chrome}`}>
      <Card>
        <button
          data-testid={"changes-summary"}
          className={`${tall} text-left ${PRESSED_ON_CARD} ${theme.typography.strong} text-ink`}
          onClick={() => review?.()}
        >
          {fill(text.title, totalsOf(changes))}
        </button>
        {shown.map((change) => (
          <button
            data-testid={`changes-row-${testIdKey(change.path)}`}
            key={change.path}
            className={`${tall} text-left ${PRESSED_ON_CARD} text-subtle truncate`}
            onClick={() => review?.(change.path)}
          >
            {fill(text.row, { ...change })}
          </button>
        ))}
        {shown.length < changes.length && (
          <span className="text-subtle">
            {fill(text.more, { n: changes.length - shown.length })}
          </span>
        )}
      </Card>
    </div>
  );
}
