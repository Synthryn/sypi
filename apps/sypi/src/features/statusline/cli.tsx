import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useStatusParts } from "./parts.ts";
import { StatusRow } from "./row.tsx";
import { PADDING } from "./view-parts.tsx";

/** The minimal status row: the shared statusline settings, full width, the density's padding in from each edge. */
export function CliStatusLine({
  app,
  client,
}: {
  readonly app: AppStore;
  readonly client: ClientStore;
}): ReactElement {
  const { columns } = useRenderContext().viewport;
  const [pad, padClass] = PADDING[useEnvironment().config.statusline.density];
  const parts = useStatusParts(app, client, columns - 2 * pad, "minimal");
  return <StatusRow parts={parts} className={padClass} />;
}
