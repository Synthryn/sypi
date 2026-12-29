import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Card } from "../../ui/surfaces.tsx";

/** A plugin panel: a card in the surface tone (one step above the canvas), with no border. */
export function PanelFrame({ children }: { readonly children: ReactNode }): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <Card
      fill="bg-surface"
      compact={config.density === "compact"}
      className={theme.typography.body}
    >
      {children}
    </Card>
  );
}
