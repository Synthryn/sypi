import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStatusParts } from "./parts.ts";
import { StatusRow } from "./row.tsx";

/**
 * The zen band: the shared statusline settings on one row, two cells in from each edge. A narrow
 * window drops the least important segment first (never the model), then clips the one left.
 */
export function ZenStatusLine({
  app,
  client,
}: {
  readonly app: AppStore;
  readonly client: ClientStore;
}): ReactElement {
  const { columns } = useRenderContext().viewport;
  const parts = useStatusParts(app, client, columns - 4, "zen");
  return <StatusRow parts={parts} className="px-col-2" />;
}
