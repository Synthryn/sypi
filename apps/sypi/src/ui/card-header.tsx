import type { ReactElement, ReactNode } from "react";
import type { JSX } from "@synthryn/sytui/jsx-runtime";
import { useEnvironment } from "../theme/context.tsx";
import { IconButton } from "./button.tsx";

/**
 * The top row of a viewer card: an optional status mark, the title taking the free width, the
 * view's own chips and actions, then the close button last. Every viewer closes from the same
 * corner with the same button.
 */
export function CardHeader({
  lead,
  title,
  closeLabel,
  onClose,
  onKeyDown,
  children,
}: {
  readonly lead?: ReactNode;
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly onKeyDown?: JSX.IntrinsicElements["div"]["onKeyDown"];
  /** Chips and actions between the title and the close button. */
  readonly children?: ReactNode;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  return (
    <div className={`flex flex-row items-center ${gap}`} {...(onKeyDown ? { onKeyDown } : {})}>
      {lead}
      <span className={`flex-1 min-w-0 truncate ${theme.typography.strong} text-ink`}>{title}</span>
      {children}
      <IconButton icon="close" variant="quiet" label={closeLabel} onPress={onClose} />
    </div>
  );
}
