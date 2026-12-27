import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../theme/context.tsx";
import { px } from "./space.ts";

interface ListProps {
  readonly box?: boolean;
  readonly divided?: boolean;
  readonly label?: string;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

export function List({
  box = false,
  divided = false,
  label,
  className = "",
  testId,
  children,
}: ListProps): ReactElement {
  return (
    <div
      role="list"
      {...(label === undefined ? {} : { "aria-label": label })}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col ${box ? "rounded-card border border-hair overflow-hidden" : ""} ${divided ? "divide-y divide-hair" : ""} ${className}`}
    >
      {children}
    </div>
  );
}

export function ListHeading({
  className = "",
  flush = false,
  children,
}: {
  readonly className?: string;
  /** No blank row above: the heading sits right under what precedes it. */
  readonly flush?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      className={`${px(2)} ${flush ? "" : "pt-row-1"} ${theme.typography.caption} font-medium text-subtle ${className}`}
    >
      {children}
    </div>
  );
}
