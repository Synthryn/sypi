import type { ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { StatuslineConfig } from "../../config/domains/statusline.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useStatusParts } from "./parts.ts";
import { StatusRow } from "./row.tsx";
import { barPadding } from "./view-parts.tsx";

/** The minimal status row: the shared statusline settings, full width, the density's padding in from each edge. */
export function CliStatusLine({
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
  const { config } = useEnvironment();
  const viewport = useRenderContext().viewport;
  const columns = width ?? viewport.columns;
  const [pad, padClass] = barPadding((settings ?? config.statusline).density, config.density);
  const parts = useStatusParts(app, client, columns - 2 * pad, "minimal", settings);
  return <StatusRow parts={parts} className={padClass} />;
}
