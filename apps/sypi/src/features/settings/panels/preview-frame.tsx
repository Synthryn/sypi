import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../../../theme/context.tsx";
import { Disclosure } from "../../../ui/index.ts";

/** The box Full and Minimal draw a preview in: a bordered card under its title, or a closed disclosure when narrow. */
export function CardFrame({
  part,
  title,
  narrow,
  children,
}: {
  readonly part: string;
  readonly title: string;
  readonly narrow: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  return narrow ? (
    <Disclosure testId={`settings-preview-${part}`} title={title} defaultOpen={false}>
      {children}
    </Disclosure>
  ) : (
    <div
      data-testid={`settings-preview-${part}`}
      className="overflow-hidden bg-canvas rounded-card border border-hair"
    >
      {part === "theme" ? null : (
        <div className="bg-surface text-subtle px-1">
          <span className={theme.typography.footnote}>{title}</span>
        </div>
      )}
      {children}
    </div>
  );
}
