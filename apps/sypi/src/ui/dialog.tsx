import type { ReactElement, ReactNode } from "react";
import { Sheet as SytuiSheet, useRenderContext, type SheetSide } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { OnCardProvider } from "./ground.ts";
import { px, py } from "./space.ts";
import { useVeil } from "./modals-open.ts";
import { Contained } from "./contained.tsx";

interface SheetProps {
  readonly isOpen?: boolean;
  readonly side?: SheetSide;
  readonly title?: string;
  /** Width in columns for left/right sheets (default 36). */
  readonly width?: number;
  readonly isDismissable?: boolean;
  readonly onClose: () => void;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
  /** No padding and no fill of its own: the content draws its rows edge to edge. */
  readonly flush?: boolean;
}

const SHEET_EDGE: Readonly<Record<SheetSide, string>> = {
  left: "border-0 rounded-none border-r border-hair",
  right: "border-0 rounded-none border-l border-hair",
  top: "border-0 rounded-none border-b border-hair",
  bottom: "border-0 rounded-none border-t border-hair",
};

export function Sheet({
  isOpen = true,
  side = "right",
  title,
  width = 36,
  isDismissable = true,
  onClose,
  className = "",
  testId,
  flush = false,
  children,
}: SheetProps): ReactElement | null {
  const { columns } = useRenderContext().viewport;
  const { theme } = useEnvironment();
  useVeil(isOpen);
  if (!isOpen) return null;

  const horizontal = side === "left" || side === "right";
  const clampedWidth = Math.max(20, Math.min(width, columns - 4));

  return (
    <SytuiSheet
      isOpen
      side={side}
      isDismissable={isDismissable}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      // This panel is the sheet's one frame. A function replaces the library's border, corners and
      // half-window size; plain classes would be added to them.
      className={() =>
        `flex flex-col text-ink ${SHEET_EDGE[side]} ${flush ? "" : `bg-overlay ${px(2)} ${py(1)}`} ${className}`
      }
      {...(horizontal
        ? { style: ({ defaultStyle }) => ({ ...defaultStyle, width: `${clampedWidth}ch` }) }
        : {})}
    >
      <OnCardProvider value>
        {title === undefined ? null : (
          <div className={`pb-row-1 ${theme.typography.body} ${theme.typography.strong} text-ink`}>
            {title}
          </div>
        )}
        <div className="flex flex-col flex-1 min-h-0">
          <Contained what={title ?? "Panel"} onClose={onClose}>
            {children}
          </Contained>
        </div>
      </OnCardProvider>
    </SytuiSheet>
  );
}
