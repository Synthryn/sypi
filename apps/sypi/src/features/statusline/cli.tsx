import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStatusParts } from "./parts.ts";
import { StatusRow } from "./row.tsx";

/** The minimal status row: the shared statusline settings, full width, one cell in from each edge. */
export function CliStatusLine({
  app,
  client,
}: {
  readonly app: AppStore;
  readonly client: ClientStore;
}): ReactElement {
  const { columns } = useRenderContext().viewport;
  const parts = useStatusParts(app, client, columns - 2, "minimal");
  return <StatusRow parts={parts} className="px-col-1" />;
}
