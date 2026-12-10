import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { OnCardProvider } from "../../ui/ground.ts";
import { Rounded } from "../../ui/rounded.tsx";
import { px } from "../../ui/space.ts";

/** A plugin panel: the surface tone (one step above the canvas) with the card radius and no border. */
export function PanelFrame({ children }: { readonly children: ReactNode }): ReactElement {
  const { config, theme } = useEnvironment();
  const compact = config.density === "compact";
  // A compact panel has no row of padding to give a corner border on cells: it stays square.
  if (compact)
    return (
      <div
        className={`flex flex-col bg-surface rounded-card ${theme.typography.body} ${px(1)} py-0`}
      >
        <OnCardProvider value>{children}</OnCardProvider>
      </div>
    );
  return (
    <Rounded
      fill="bg-surface"
      radius="rounded-card"
      pad={`${px(2)} py-row-1`}
      cellPad={px(1)}
      className={`flex flex-col ${theme.typography.body}`}
    >
      <OnCardProvider value>{children}</OnCardProvider>
    </Rounded>
  );
}
