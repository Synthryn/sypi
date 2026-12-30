import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";

/** A command's argument hint, drawn `after` the draft's cells on the draft's own line. */
export function ArgumentHint({
  hint,
  after,
}: {
  readonly hint: string | undefined;
  readonly after: number;
}): ReactElement | null {
  const { theme } = useEnvironment();
  return hint === undefined ? null : (
    <div data-testid="composer-argument-hint" className="absolute top-0 left-0 flex flex-row">
      <span className="shrink-0" style={{ width: `${after}ch` }} />
      <span className={`whitespace-pre text-subtle ${theme.typography.body}`}>{hint}</span>
    </div>
  );
}
