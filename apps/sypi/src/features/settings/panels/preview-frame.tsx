import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../../../theme/context.tsx";
import { Disclosure } from "../../../ui/index.ts";
import { Rounded, useCellCorners } from "../../../ui/rounded.tsx";

/** With graphics the card's border takes a cell each side and a row on top: the title strip reaches back over them to sit flush. */
const STRIP_ACROSS_BORDER = "-mx-[1ch] -mt-[1rem] px-[2ch] rounded-t-card";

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
  const cells = useCellCorners();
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
          className={`bg-surface text-subtle ${theme.typography.footnote} ${cells ? "px-1" : STRIP_ACROSS_BORDER}`}
        >
          {title}
        </div>
      )}
      {children}
    </Rounded>
  );
}
