import type { ReactElement } from "react";
import { Button as Pressable } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { Icon, IconSlot } from "./icon.tsx";
import type { IconId } from "../theme/tokens.ts";
import { Kbd } from "./kbd.tsx";
import { useGraphics } from "../shell/graphics.tsx";
import { gap, px } from "./space.ts";

export interface ChromeButtonProps {
  readonly icon: IconId;
  readonly label: string;
  readonly testId: string;
  readonly onPress: () => void;
  /** Key chord shown as a flat key cap after the label; omitted when undefined. */
  readonly keys?: string;
  /** Full width with centred content, two rows tall on pixels and three on cells (the outline's
   * rows, kept in ASCII mode too so the label sits centred and the rows below stay put). */
  readonly block?: boolean;
  /** Left out of the Tab order (a header shortcut that has its own key). */
  readonly skipTab?: boolean;
  /** Accessible name when it differs from the visible label. */
  readonly ariaLabel?: string;
}

/**
 * The mock's chrome secondary button (header Commands, sidebar New session): a raised fill in a
 * hairline outline, hover lifts it to `mist`, icon + label + optional key cap.
 */
export function ChromeButton(props: ChromeButtonProps): ReactElement {
  const { theme } = useEnvironment();
  const cells = !useGraphics();
  const size =
    props.block === true
      ? `w-full justify-center ${cells ? "min-h-[3rem]" : "min-h-[2rem]"}`
      : "shrink-0";
  return (
    <Pressable
      variant="quiet"
      size="sm"
      excludeFromTabOrder={props.skipTab === true}
      aria-label={props.ariaLabel ?? props.label}
      data-testid={props.testId}
      onPress={props.onPress}
      className={({ defaultClassName, isHovered }) =>
        `${defaultClassName ?? ""} flex flex-row items-center ${size} rounded-button ring-1 ring-inset ring-hair ${px(1)} ${gap(1)} ${theme.typography.chrome} text-ink ${
          isHovered ? "bg-mist" : "bg-raised"
        }`
      }
    >
      <IconSlot>
        <Icon name={props.icon} />
      </IconSlot>
      <span className="shrink-0 whitespace-nowrap">{props.label}</span>
      {props.keys !== undefined && <Kbd keys={props.keys} literal flat />}
    </Pressable>
  );
}
