import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { OnCardProvider } from "../../ui/ground.ts";
import { px } from "../../ui/space.ts";

/** A plugin panel: the surface tone (one step above the canvas) with the card radius and no border. */
export function PanelFrame({ children }: { readonly children: ReactNode }): ReactElement {
  const { config, theme } = useEnvironment();
  const compact = config.density === "compact";
  return (
    <div
      className={`flex flex-col bg-surface ${theme.radius.card} ${theme.typography.body} ${compact ? `${px(1)} py-0` : `${px(2)} py-[16px]`}`}
    >
      <OnCardProvider value>{children}</OnCardProvider>
    </div>
  );
}
