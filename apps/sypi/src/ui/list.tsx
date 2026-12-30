import { type ReactElement, type ReactNode, type Ref } from "react";
import {
  Button as Pressable,
  Group,
  Input,
  SearchField as Field,
  type DirectHandle,
  type KeyboardEvent,
} from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { useSearchHeight, useSearchRows } from "./search-rows.ts";
import { useNoColor } from "./no-color.ts";
import { useInSheet, useOnCard } from "./ground.ts";
import type { IconId } from "../theme/tokens.ts";
import { Icon, IconSlot } from "./icon.tsx";
import { fieldInk } from "./text-box.tsx";
import { useMetrics } from "./metrics.ts";
import { INSET_RING, PRESSED, ROW_FOCUS } from "./surfaces.tsx";
import { Kbd } from "./kbd.tsx";
import { gap, px, py, SHEET_BLEED } from "./space.ts";
import { testIdKey } from "./test-id.ts";
import { useRevealSelf } from "./reveal-on-select.ts";
import { fill } from "../text/template.ts";
import { SMALL_CONTROL, contentSized, focusClasses, withoutFocusColors } from "./control-size.ts";

/**
 * The one row of a list or menu: an icon in a column of its own (so titles align), a title with an
 * optional subtitle, an accessory (a chip, a check) and the shortcut as a key cap at the end.
 */
export function ListRow({
  title,
  subtitle,
  icon,
  leading,
  accessory,
  marks,
  shortcut,
  selected = false,
  dense = false,
  tight = false,
  centred = false,
  card = false,
  plain,
  tabStop = true,
  reveal = true,
  disabled = false,
  testId,
  className = "",
  onPress,
  onPressStart,
  onHover,
  children,
}: {
  /** The words and the accessible name; a row that draws its own `children` has none. */
  readonly title?: string;
  readonly subtitle?: string;
  readonly icon?: IconId;
  /** Drawn in the icon column instead of `icon`, for a glyph the person's settings chose. */
  readonly leading?: ReactNode;
  readonly accessory?: ReactNode;
  /** Small marks drawn beside the title (a pin, a `current` badge). */
  readonly marks?: ReactNode;
  readonly shortcut?: string;
  readonly selected?: boolean;
  /** One row tall where the window allows (a long list in a sidebar); touch windows keep the full target. */
  readonly dense?: boolean;
  /** One cell of side padding and gap in place of two: the minimal list sits its content closer to the edge. An `inset` row drops its padding. */
  readonly tight?: boolean;
  /** The leading mark sits mid-height on a two-line row, not on its first line (a checkbox). */
  readonly centred?: boolean;
  /** A card of its own (raised, card radius) rather than a row on a list's ground: a recent session on the home. */
  readonly card?: boolean;
  /**
   * A row of a sidebar or a read-out: always one text row per line, no icon column unless it has an
   * icon, square at the list's edge (`flush`) or rounded with one column of padding (`inset`).
   * A row without `onPress` is plain.
   */
  readonly plain?: "flush" | "inset";
  /** Whether Tab stops here; false for rows a list steers with the arrow keys. */
  readonly tabStop?: boolean;
  /** Whether the row scrolls itself into view when selected; false in a list that mounts rows as they scroll by. */
  readonly reveal?: boolean;
  readonly disabled?: boolean;
  /** The `data-testid`; defaults to `row-<title>`. */
  readonly testId?: string;
  readonly className?: string;
  /** Without it the row only reads: it takes no focus and no click. */
  readonly onPress?: () => void;
  /** Called as the press begins (pointer down), for a page whose keys must act on the row before the release. */
  readonly onPressStart?: () => void;
  /** Called when the pointer starts hovering the row, so a list can move its highlight with the mouse. */
  readonly onHover?: () => void;
  /** Drawn in place of the icon column and the words. */
  readonly children?: ReactNode;
}): ReactElement {
  const { theme, graphics } = useEnvironment();
  const metrics = useMetrics();
  const self = useRevealSelf(selected && reveal);
  const noColor = useNoColor();
  // With no fill to show the choice, a mark does.
  const chosen = noColor && selected;
  const bleed = useInSheet() && !card;
  const wide = bleed ? SHEET_BLEED : "w-full";
  const look = plain ?? (onPress === undefined ? "flush" : undefined);
  const lead = leading ?? (icon === undefined ? null : <Icon name={icon} />);
  const subtitleType = theme.typography.footnoteSize;
  const content = (
    <div
      className={`flex flex-row items-center w-full min-w-0 ${gap(look !== undefined || tight ? 1 : 2)}`}
    >
      {chosen ? <span aria-hidden>›</span> : null}
      {children ?? (
        <>
          {look !== undefined && lead === null ? null : (
            <IconSlot top={subtitle !== undefined && !centred}>{lead}</IconSlot>
          )}
          <div className="flex flex-col flex-1 min-w-0">
            {marks === undefined ? (
              <span className={`truncate text-ink ${theme.typography.body}`}>{title}</span>
            ) : (
              <div className={`flex flex-row items-center min-w-0 ${gap(1)}`}>
                <span className={`truncate text-ink ${theme.typography.body}`}>{title}</span>
                {marks}
              </div>
            )}
            {subtitle === undefined ? null : (
              // A box of its own: linear mode reads two text runs side by side as one word.
              <div className="flex flex-col min-w-0">
                <span
                  className={`truncate ${subtitleType} ${selected ? "text-ink" : "text-subtle"}`}
                >
                  {subtitle}
                </span>
              </div>
            )}
          </div>
        </>
      )}
      {accessory}
      {shortcut === undefined ? null : <Kbd keys={shortcut} literal />}
    </div>
  );
  const id = testId ?? (title === undefined ? undefined : `row-${testIdKey(title)}`);
  const attributes = {
    ...(id === undefined ? {} : { "data-testid": id }),
    "data-selected": selected ? "true" : undefined,
  };
  const pressable = onPress !== undefined && !disabled;
  const plainClasses =
    look === undefined
      ? ""
      : `flex flex-row items-center ${wide} min-w-0 ${look === "inset" ? "rounded-row" : ""} ${
          selected ? "bg-selected text-ink" : pressable ? `hover:bg-mist ${PRESSED}` : ""
        } ${disabled ? "text-subtle" : ""} ${className}`;
  const body =
    look === undefined ? (
      content
    ) : (
      <div
        className={`flex flex-row items-center self-stretch w-full min-w-0 ${px(bleed ? 1 : look === "flush" ? 2 : tight ? 0 : 1)} ${py(0)}`}
      >
        {content}
      </div>
    );
  if (onPress === undefined) {
    return (
      <div ref={self} role="listitem" {...attributes} className={plainClasses}>
        {body}
      </div>
    );
  }
  return (
    <Pressable
      ref={self}
      {...(title === undefined ? {} : { "aria-label": title })}
      {...attributes}
      variant="quiet"
      size={look !== undefined || (dense && !metrics.touch) ? SMALL_CONTROL : metrics.button}
      isDisabled={disabled}
      excludeFromTabOrder={!tabStop}
      onPress={onPress}
      {...(onPressStart === undefined ? {} : { onPressStart })}
      {...(onHover === undefined ? {} : { onHoverStart: onHover })}
      className={({ defaultClassName }) => {
        // On cells a focused row shows the tint only: a ring is a box painted over its neighbours.
        const kit = graphics
          ? withoutFocusColors(defaultClassName)
          : withoutFocusColors(defaultClassName).replace(/data-\[focus-visible\]:ring-\S+/gu, "");
        const focus = graphics ? INSET_RING : ROW_FOCUS;
        // The library's focus marks stay; a plain row's sizes and fills are its own.
        if (look !== undefined) {
          // Two cells for each of SyTUI's brackets, the width the words around the row allow for.
          const brackets = noColor
            ? "[&>[aria-hidden]]:w-col-2 [&>[aria-hidden]:last-child]:text-right"
            : "";
          return `${focusClasses(kit)} ${plainClasses} ${focus} ${brackets} text-left`;
        }
        // The kit's hover (`mist`) would paint over the selected fill: a chosen row keeps it under the pointer.
        const states = selected
          ? contentSized(kit).replace(/data-\[hovered\]:bg-\S+/u, "data-[hovered]:bg-selected")
          : contentSized(kit);
        // Centred: under NO_COLOR SyTUI wraps the content in "[ " and " ]", which must meet the words, not a card's padding row.
        // On a sheet's column the row's own padding is the whole of it: the kit's would add to it.
        const skin = bleed ? states.replace(/(?<=^|\s)px-\d+(?=\s|$)/gu, "") : states;
        const own = `${selected ? "bg-selected" : card ? "bg-raised" : ""} ${skin} ${wide} items-center text-left`;
        return `${own} ${px(tight || bleed ? 1 : 2)} ${card ? `rounded-card ${py(1)}` : ""} ${focus} ${className}`;
      }}
    >
      {body}
    </Pressable>
  );
}

/**
 * The last row of a long list: it shows the next rows. `left` is how many rows are still hidden;
 * nothing is drawn when none are.
 */
export function LoadMore({
  left,
  testId,
  onPress,
}: {
  readonly left: number;
  readonly testId?: string;
  readonly onPress: () => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  if (left <= 0) return null;
  return (
    <ListRow
      title={fill(config.responsive.loadMoreLabel, { count: left })}
      icon="more"
      testId={testId ?? "load-more"}
      onPress={onPress}
    />
  );
}

/**
 * The search box every list uses: a rounded box with a search icon and the clear button SyTUI adds
 * while there is text. Esc clears the text; with none left it runs `onEscape` (a sheet closes) or,
 * without one, lets focus go.
 */
export function SearchField({
  value,
  onChange,
  onSubmit,
  label,
  placeholder,
  autoFocus,
  onKeyDown,
  onEscape,
  testId = "search-field",
  fieldRef,
  fieldKey = "search",
  icon = "search",
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit?: (value: string) => void;
  /** The accessible name. */
  readonly label: string;
  readonly placeholder?: string;
  readonly autoFocus?: boolean;
  /** Sees every key before the field does. */
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  /** Esc closes what holds the field at once, even with text in it. */
  readonly onEscape?: () => void;
  readonly testId?: string;
  /** For a page that moves the focus into the field. */
  readonly fieldRef?: Ref<DirectHandle>;
  /** A new key remounts the field, as a change of mode does. */
  readonly fieldKey?: string;
  readonly icon?: IconId;
}): ReactElement {
  const [rows, height] = [useSearchRows(), useSearchHeight()];
  // A boxed field takes the ground it sits on: no second box inside a card.
  const [ground, line] = useOnCard()
    ? ["bg-overlay", "border-input pixel:border-hair pixel:focus-within:border-focus"]
    : ["bg-canvas", "border-hair"];
  const box =
    rows === 1
      ? "h-[1rem] bg-canvas"
      : `${height} rounded-field border ${line} focus-within:border-focus ${ground}`;
  return (
    <Field
      key={fieldKey}
      aria-label={label}
      value={value}
      onChange={onChange}
      {...(onSubmit === undefined ? {} : { onSubmit })}
      autoFocus={autoFocus === true}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.key !== "Escape" || event.modifiers.length > 0) return;
        if (onEscape !== undefined) {
          // Handled here: the sheet's own dismiss must not close it a second time.
          event.stopPropagation();
          onEscape();
          // An Escape the page already used (close a prompt, drop a capture) keeps the focus here.
        } else if (value === "" && !event.defaultPrevented) event.target.blur();
      }}
      className={() => "flex flex-col w-full"}
    >
      <Group className={() => `flex flex-row items-center gap-1 px-2 ${box}`}>
        <Icon name={icon} className="text-subtle" />
        <Input
          {...(fieldRef === undefined ? {} : { ref: fieldRef })}
          data-testid={testId}
          className={() => `flex-1 min-w-[8ch] px-2 py-0 text-foreground ${fieldInk(value)}`}
          {...(placeholder === undefined ? {} : { placeholder })}
        />
      </Group>
    </Field>
  );
}
