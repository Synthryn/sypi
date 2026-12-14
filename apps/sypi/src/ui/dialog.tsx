import type { ReactElement, ReactNode, RefObject } from "react";
import {
  Dialog,
  Modal,
  ModalOverlay,
  Popover,
  Sheet as SytuiSheet,
  useRenderContext,
  type DirectHandle,
  type SheetSide,
} from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { Button } from "./button.tsx";
import { OnCardProvider } from "./ground.ts";
import { SheetFrame } from "./sheet.tsx";
import { gap, gapY, px, py } from "./space.ts";
import { testIdKey } from "./test-id.ts";
import { isDangerTone, type Tone } from "./tone.ts";

export interface DialogBodyProps {
  readonly actions?: ReactNode;
  readonly scroll?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}

/** Padded body for dialogs with an optional pinned action row at the bottom. */
export function DialogBody({
  actions,
  scroll = false,
  className = "",
  children,
}: DialogBodyProps): ReactElement {
  const outer = scroll ? `flex flex-col flex-1 min-h-0 ${gapY(1)}` : `flex flex-col ${gapY(1)}`;
  const inner = scroll
    ? `flex flex-col flex-1 min-h-0 overflow-y-auto ${gapY(1)}`
    : `flex flex-col ${gapY(1)}`;
  return (
    <div className={`${outer} ${className}`}>
      <div className={inner}>{children}</div>
      {actions === undefined ? null : (
        <div className={`flex flex-row flex-wrap items-center justify-end shrink-0 ${gap(1)}`}>
          {actions}
        </div>
      )}
    </div>
  );
}

export interface ConfirmDialogProps {
  readonly isOpen?: boolean;
  readonly title: string;
  readonly message: ReactNode;
  readonly confirm?: string;
  readonly cancel?: string;
  readonly tone?: Extract<Tone, "accent" | "danger" | "error">;
  /** Fixed dialog width in terminal columns (default 56, clamped to viewport). */
  readonly width?: number;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
  readonly testId?: string;
}

/**
 * Standardized centered fixed-size confirmation dialog over a `bg-scrim` backdrop with `bg-overlay`
 * surface, Cancel + Confirm/Destructive buttons, and Esc dismissal.
 */
export function ConfirmDialog({
  isOpen = true,
  title,
  message,
  confirm = "Confirm",
  cancel = "Cancel",
  tone = "accent",
  width = 56,
  onConfirm,
  onClose,
  testId,
}: ConfirmDialogProps): ReactElement | null {
  const { columns } = useRenderContext().viewport;
  const { theme } = useEnvironment();
  if (!isOpen) return null;

  const confirmVariant = isDangerTone(tone) ? "destructive" : "primary";
  const clampedWidth = Math.max(24, Math.min(width, columns - 4));

  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      className={() =>
        "w-full h-full flex flex-col items-center justify-center bg-scrim px-2 py-row-1"
      }
    >
      <Modal className={() => "max-h-full"}>
        <Dialog
          role="alertdialog"
          aria-label={title}
          data-testid={testId ?? `confirm-${testIdKey(title)}`}
          className={() => "flex flex-col max-h-full"}
          style={{ width: `${clampedWidth}ch` }}
        >
          <SheetFrame
            title={title}
            fill="bg-overlay"
            onClose={onClose}
            footer={
              <>
                <Button label={cancel} variant="secondary" onPress={onClose} />
                <Button label={confirm} variant={confirmVariant} onPress={onConfirm} autoFocus />
              </>
            }
          >
            <DialogBody>
              <div className={`${theme.typography.body} text-subtle`}>{message}</div>
            </DialogBody>
          </SheetFrame>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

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
