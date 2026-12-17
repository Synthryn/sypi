import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../../../theme/context.tsx";
import { Disclosure } from "../../../ui/index.ts";
import { Rounded } from "../../../ui/rounded.tsx";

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
    <Rounded
      data-testid={`settings-preview-${part}`}
      fill="bg-canvas"
      radius="rounded-card"
      pad=""
      cellPad=""
      outline="border-hair"
    >
      {part === "theme" ? null : (
        <div
          className={`border-b border-hair bg-surface px-1 text-subtle ${theme.typography.footnote}`}
        >
          {title}
        </div>
      )}
      {children}
    </Rounded>
  );
}
