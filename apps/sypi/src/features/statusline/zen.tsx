import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { StatuslineConfig } from "../../config/domains/statusline.ts";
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
  settings,
  width,
}: {
  readonly app: AppStore;
  readonly client: ClientStore;
  /** Staged settings and the columns of the room the bar sits in, for a preview. */
  readonly settings?: StatuslineConfig;
  readonly width?: number;
}): ReactElement {
  const viewport = useRenderContext().viewport;
  const columns = width ?? viewport.columns;
  const parts = useStatusParts(app, client, columns - 4, "zen", settings);
  return <StatusRow parts={parts} className="px-col-2" />;
}
