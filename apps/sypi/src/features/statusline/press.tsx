import type { ReactElement, ReactNode } from "react";
import { Button as Pressable } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import type { Placed } from "./layout.ts";

/**
 * A segment that runs an action when pressed: a quiet button, so hover, focus and Tab come from
 * the kit, one row tall on a desktop and a full tap target on a phone.
 */
export function PressSegment({
  action,
  label,
  className,
  children,
}: {
  readonly action: string;
  readonly label: string;
  readonly className: string;
  readonly children: ReactNode;
}): ReactElement {
  const { actions } = useEnvironment();
  const metrics = useMetrics();
  return (
    <Pressable
      aria-label={label}
      data-testid={`statusline-${action}`}
      variant="quiet"
      size={metrics.touch ? metrics.button : "sm"}
      onPress={() => void actions.run(action)}
      // A desktop segment drops the kit's column of padding: the separator alone spaces the bar, as in the mockup.
      className={({ defaultClassName }) =>
        `${metrics.touch ? defaultClassName : (defaultClassName ?? "").replace("px-2", "")} ${className}`
      }
    >
      {children}
    </Pressable>
  );
}

/** `body` as a button for a segment that has an action, else as it is. */
export function press(item: Placed, className: string, body: ReactElement): ReactElement {
  return item.action === undefined ? (
    body
  ) : (
    <PressSegment key={item.id} action={item.action} label={item.text} className={className}>
      {body}
    </PressSegment>
  );
}
