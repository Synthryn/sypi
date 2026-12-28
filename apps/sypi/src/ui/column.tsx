import type { CSSProperties, ReactElement, ReactNode } from "react";
import { useMetrics } from "./metrics.ts";
import { px } from "./space.ts";
import { useTranscriptLayout } from "./transcript-layout.ts";

/** A block on the conversation's text column: centred, its width and the page margin. */
export function Column({
  children,
  className = "shrink-0",
  style,
  testId,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly testId?: string;
}): ReactElement {
  const { columnWidth } = useTranscriptLayout();
  const { page } = useMetrics();
  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col w-full self-center ${px(page)} ${className}`}
      style={{ ...style, maxWidth: `${columnWidth}ch` }}
    >
      {children}
    </div>
  );
}
