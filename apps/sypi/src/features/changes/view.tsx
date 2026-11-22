import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../session-commands/model.ts";
import { sameChanges, selectChanges, totalsOf } from "./model.ts";

/** The sidebar module: every changed file with its added and removed lines, under a totals heading. */
export function ChangesList({ client }: { readonly client: ClientStore }): ReactElement | null {
  const { config, theme } = useEnvironment();
  const changes = useStore(client, selectChanges, sameChanges);
  if (changes.length === 0) return null;
  const text = config.changes;
  const shown = changes.slice(0, config.changes.maxRows);
  return (
    <div className={`flex flex-col px-2 ${theme.typography.chrome}`}>
      <span className={`${theme.typography.strong} text-ink`}>
        {fill(text.title, totalsOf(changes))}
      </span>
      {shown.map((change) => (
        <span key={change.path} className="text-subtle truncate">
          {fill(text.row, { ...change })}
        </span>
      ))}
      {shown.length < changes.length && (
        <span className="text-subtle">{fill(text.more, { n: changes.length - shown.length })}</span>
      )}
    </div>
  );
}
