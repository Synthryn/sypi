import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { ActionRegistry } from "../actions/registry.ts";
import { fitHints } from "../features/key-hints.tsx";
import { useActionLabel } from "../features/tour/label.ts";
import { fillActions } from "../features/tour/model.ts";
import { useEnvironment } from "../theme/context.tsx";
import { py } from "../ui/index.ts";

/** The landing's quiet key line under the composer: plain muted text, centred, cut to the width. */
export function LandingHints({
  actions,
}: {
  readonly actions: ActionRegistry;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const label = useActionLabel(actions);
  const { columns } = useRenderContext().viewport;
  if (!config.ui.hints || columns < config.responsive.narrowColumns) return null;
  const line = fitHints(fillActions(config.emptyState.hints, label), columns - 4)
    .map(([key, meaning]) => {
      const cap = key.replace(
        /(^|\+)([a-z])/gu,
        (_all, lead: string, c: string) => lead + c.toUpperCase(),
      );
      return meaning === "" ? cap : `${cap} ${meaning}`;
    })
    .join("  ");
  if (line === "") return null;
  return (
    <div
      data-testid="landing-hints"
      className={`flex flex-row justify-center shrink-0 truncate text-subtle ${py(1)} ${theme.typography.chrome}`}
    >
      {line}
    </div>
  );
}
