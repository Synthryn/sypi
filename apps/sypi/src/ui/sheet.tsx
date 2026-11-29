import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../theme/context.tsx";
import { IconButton } from "./button.tsx";
import { OnCardProvider } from "./ground.ts";
import { useMetrics } from "./metrics.ts";
import { gap, px, py } from "./space.ts";

/**
 * The frame of a sheet or modal: the title at the left, a close icon at the right, the content below
 * and an optional footer of actions. Put it inside the dialog; the close label is a setting.
 */
export function SheetFrame({
  title,
  onClose,
  footer,
  children,
}: {
  readonly title: string;
  readonly onClose: () => void;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const metrics = useMetrics();
  return (
    <OnCardProvider value>
      <div className={`flex flex-col bg-raised ${theme.radius.dialog} ${theme.elevation.popover}`}>
        <div className={`order-2 flex flex-col ${px(metrics.page)} ${py(1)}`}>{children}</div>
        {footer === undefined ? null : (
          <div
            className={`order-3 flex flex-row items-center justify-end ${gap(1)} ${px(metrics.page)} ${py(1)}`}
          >
            {footer}
          </div>
        )}
        {/* After the content in focus order, so a sheet opens with its own controls focused. */}
        <div
          className={`order-1 flex flex-row items-center ${gap(2)} ${px(metrics.page)} ${py(1)}`}
        >
          <span
            className={`flex-1 truncate ${theme.typography.body} ${theme.typography.strong} text-ink`}
          >
            {title}
          </span>
          <IconButton
            icon="close"
            variant="quiet"
            label={config.responsive.closeLabel}
            shortcut="Esc"
            tabStop={false}
            onPress={onClose}
          />
        </div>
      </div>
    </OnCardProvider>
  );
}
