import { useContext, type ReactElement } from "react";
import { Button as Pressable } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { Icon, IconSlot } from "./icon.tsx";
import type { IconId } from "../theme/tokens.ts";
import { Kbd } from "./kbd.tsx";
import { gap, px } from "./space.ts";
import { useRowHeights } from "./metrics.ts";
import { INSET_RING, ROW_FOCUS } from "./surfaces.tsx";
import {
  ControlHeight,
  DOUBLE_HEIGHT,
  SMALL_CONTROL,
  contentSized,
  withoutFocusColors,
} from "./control-size.ts";

interface ChromeButtonProps {
  readonly icon: IconId;
  readonly label: string;
  readonly testId: string;
  readonly onPress: () => void;
  /** Key chord shown as a flat key cap after the label; omitted when undefined. */
  readonly keys?: string;
  /** Full width with centred content, as tall as the density's control rows (kept in ASCII mode
   * too, so the label sits centred and the rows below stay put). */
  readonly block?: boolean;
  /** Accessible name when it differs from the visible label. */
  readonly ariaLabel?: string;
}

/** The chrome's secondary button (header Commands, sidebar New session). */
export function ChromeButton(props: ChromeButtonProps): ReactElement {
  const { theme, graphics } = useEnvironment();
  const { controlRows } = useRowHeights();
  const height = useContext(ControlHeight);
  const size =
    props.block === true
      ? `w-full justify-center ${controlRows}`
      : `shrink-0 ${height === "double" ? DOUBLE_HEIGHT : ""}`;
  return (
    <Pressable
      variant="quiet"
      size={SMALL_CONTROL}
      aria-label={props.ariaLabel ?? props.label}
      data-testid={props.testId}
      onPress={props.onPress}
      className={({ defaultClassName, isHovered }) =>
        `${withoutFocusColors(contentSized(defaultClassName))} ${graphics ? INSET_RING : ROW_FOCUS} flex flex-row items-center ${size} rounded-button ring-1 ring-inset ring-hair ${px(1)} ${gap(1)} ${theme.typography.chrome} text-ink ${
          // Lighter than rest under the pointer, and the accent's tint while held.
          isHovered ? "bg-overlay" : "bg-raised"
        } data-[hovered]:bg-overlay data-[pressed]:bg-selected`
      }
    >
      <IconSlot>
        <Icon name={props.icon} />
      </IconSlot>
      <span className="shrink-0 whitespace-nowrap">{props.label}</span>
      {props.keys !== undefined && <Kbd keys={props.keys} literal />}
    </Pressable>
  );
}
