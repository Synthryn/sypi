import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";

/**
 * What fills the space between a bar's left and right groups: nothing (`blank`), or one solid hair
 * line across it (`rule`), as Oh My Pi draws its bar. Strict ASCII draws `-`.
 */
export function Gap({ gap }: { readonly gap: "blank" | "rule" }): ReactElement {
  const { config } = useEnvironment();
  if (gap === "blank") return <div className="flex-1" />;
  return (
    <div aria-hidden="true" className="flex flex-row flex-1 min-w-0 px-col-1 text-hair">
      <span className="overflow-hidden whitespace-nowrap">
        {(config.appearance.ascii ? "-" : "\u2500").repeat(400)}
      </span>
    </div>
  );
}
