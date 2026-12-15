import type { ReactElement, ReactNode, RefObject } from "react";
import {
  Popover,
  Sheet as SytuiSheet,
  useRenderContext,
  type DirectHandle,
  type SheetSide,
} from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { OnCardProvider } from "./ground.ts";
import { px, py } from "./space.ts";

export interface SheetProps {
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
}

const SHEET_EDGE: Readonly<Record<SheetSide, string>> = {
  left: "border-r border-hair",
  right: "border-l border-hair",
  top: "border-b border-hair",
  bottom: "border-t border-hair",
};

/** Slide-over side sheet wrapping SyTUI's `Sheet` over a `bg-scrim` backdrop. */
export function Sheet({
  isOpen = true,
  side = "right",
  title,
  width = 36,
  isDismissable = true,
  onClose,
  className = "",
  testId,
  children,
}: SheetProps): ReactElement | null {
  const { columns } = useRenderContext().viewport;
  const { theme } = useEnvironment();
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
      className={({ defaultClassName }) => `${defaultClassName ?? ""} bg-scrim`}
    >
      <OnCardProvider value>
        <div
          className={`flex flex-col h-full bg-overlay ${SHEET_EDGE[side]} ${px(2)} ${py(1)} ${className}`}
          {...(horizontal ? { style: { width: `${clampedWidth}ch` } } : {})}
        >
          {title === undefined ? null : (
            <div
              className={`pb-row-1 ${theme.typography.body} ${theme.typography.strong} text-ink`}
            >
              {title}
            </div>
          )}
          <div className="flex flex-col flex-1 min-h-0">{children}</div>
        </div>
      </OnCardProvider>
    </SytuiSheet>
  );
}

export interface FloatingProps {
  readonly isOpen?: boolean;
  readonly triggerRef?: RefObject<DirectHandle | null>;
  readonly placement?: string;
  readonly offset?: number;
  readonly onClose?: () => void;
  readonly label?: string;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** Anchored floating popover on `bg-overlay` with `border-border` hairline. */
export function Floating({
  isOpen = true,
  triggerRef,
  placement = "bottom",
  offset = 1,
  onClose,
  label,
  className = "",
  testId,
  children,
}: FloatingProps): ReactElement | null {
  if (!isOpen) return null;

  const surfaceClass = `flex flex-col rounded-card border border-border bg-overlay ${px(1)} ${py(0)} ${className}`;

  if (triggerRef !== undefined) {
    return (
      <Popover
        isOpen
        triggerRef={triggerRef}
        placement={placement}
        offset={offset}
        {...(label === undefined ? {} : { "aria-label": label })}
        {...(onClose === undefined
          ? {}
          : {
              onOpenChange: (next) => {
                if (!next) onClose();
              },
            })}
        {...(testId === undefined ? {} : { "data-testid": testId })}
        className={() => surfaceClass}
      >
        <OnCardProvider value>{children}</OnCardProvider>
      </Popover>
    );
  }

  return (
    <div
      role="listbox"
      {...(label === undefined ? {} : { "aria-label": label })}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={surfaceClass}
    >
      <OnCardProvider value>{children}</OnCardProvider>
    </div>
  );
}
