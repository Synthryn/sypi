import type { ReactElement } from "react";
import { fill } from "../../text/template.ts";
import { useShortcut } from "../../ui/shortcut.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { EmptyState, ErrorState, Loading, Skeleton } from "../../ui/index.ts";
import type { Library, LibraryState } from "./types.ts";

/** What stands in place of the rows: loading, unavailable, no sessions at all or none that match. */
export function EmptyList({
  library,
  state,
  total,
}: {
  readonly library: Library;
  readonly state: LibraryState;
  /** Every session in scope, archived ones included. */
  readonly total: number;
}): ReactElement {
  const ui = useEnvironment().config.library;
  const newKey = useShortcut("session.new");
  if (state.filtering || state.status === "loading")
    return (
      <div className="flex flex-col px-2">
        <Loading label={state.filtering ? ui.filtering : ui.loading} />
        <Skeleton rows={3} />
      </div>
    );
  if (state.status === "unavailable")
    return <ErrorState title={ui.unavailable} onRetry={() => void library.open()} />;
  if (state.query.trim() !== "" || total > 0)
    return <EmptyState icon="search" title={ui.noMatches} />;
  return (
    <EmptyState
      icon="session"
      iconTone="accent"
      title={ui.noSessionsTitle}
      hint={fill(ui.noSessions, {
        newSession: newKey === undefined ? "/new" : `${newKey} or /new`,
      })}
    />
  );
}
