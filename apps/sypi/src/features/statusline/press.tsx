import type { ReactElement, ReactNode } from "react";
import { Button as Pressable } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { INSET_RING, ROW_FOCUS } from "../../ui/surfaces.tsx";
import type { Placed } from "./layout.ts";
import { SMALL_CONTROL, withoutFocusColors } from "../../ui/control-size.ts";

/** A desktop segment drops the kit's column of padding, so the separator alone spaces the bar. */
export const bareSegment = (kit: string): string => kit.replace("px-2", "").replace("rounded", "");

/**
 * Half a column of the separator's space on each side: the round focus ring stands clear of the first
 * and last letters, and the margin takes the room back, so nothing in the bar moves.
 */
const RING_ROOM = "-mx-[0.5ch] px-[0.5ch] rounded-control";

/**
 * A segment that runs an action when pressed: a quiet button, so hover, focus and Tab come from
 * the kit, one row tall on a desktop and a full tap target on a phone.
 */
function PressSegment({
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
  const { actions, graphics } = useEnvironment();
  const metrics = useMetrics();
  return (
    <Pressable
      aria-label={label}
      data-testid={`statusline-${action}`}
      variant="quiet"
      size={metrics.touch ? metrics.button : SMALL_CONTROL}
      onPress={() => void actions.run(action)}
      className={({ defaultClassName }) => {
        const kit = withoutFocusColors(defaultClassName);
        return `${metrics.touch ? kit : `${bareSegment(kit)} ${graphics ? RING_ROOM : ""}`} ${className} ${graphics ? INSET_RING : ROW_FOCUS}`;
      }}
    >
      {children}
    </Pressable>
  );
}

export function press(item: Placed, className: string, body: ReactElement): ReactElement {
  return item.action === undefined ? (
    body
  ) : (
    <PressSegment key={item.id} action={item.action} label={item.text} className={className}>
      {body}
    </PressSegment>
  );
}
