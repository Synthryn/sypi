import { Fragment, type ReactElement, type ReactNode } from "react";
import {
  Button as Pressable,
  Group,
  Input,
  SearchField as Field,
  ToggleButton,
  ToggleButtonGroup,
  useRenderContext,
  type KeyboardEvent,
} from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { useUiMode } from "../slots/slot.tsx";
import type { IconId } from "../theme/tokens.ts";
import { Icon, IconSlot } from "./icon.tsx";
import { fieldInk } from "./text-box.tsx";
import { useMetrics } from "./metrics.ts";
import { graphemes } from "../text/graphemes.ts";
import { gap, gapY, px, py } from "./space.ts";
import { testIdKey } from "./test-id.ts";
import { useRevealSelf } from "./reveal-on-select.ts";
import { fill } from "../text/template.ts";
import {
  Capped,
  fillOf,
  LESS_ONE_CELL,
  Rounded,
  useCappedRow,
  useCellCorners,
} from "./rounded.tsx";

/** A row's fill, radius and padding, which its fill box draws on cells. */
const ROW_FILL = /^(?:data-\[[a-z-]+\]:)?bg-|^rounded(?:-[a-z-]+)?$|^p[xy]-/u;

/**
 * One row of a list or menu: an icon in a column of its own (so titles align), a title with an
 * optional subtitle, an accessory (a chip, a check) and the shortcut as a footnote at the end.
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
  tabStop = true,
  disabled = false,
  testId,
  onPress,
  onHover,
}: {
  readonly title: string;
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
  /** One cell of side padding and gap in place of two: the minimal list sits its content closer to the edge. */
  readonly tight?: boolean;
  /** The leading mark sits mid-height on a two-line row, not on its first line (a checkbox). */
  readonly centred?: boolean;
  /** A card of its own (raised, card radius) rather than a row on a list's ground: a recent session on the home. */
  readonly card?: boolean;
  /** Whether Tab stops here; false for rows a list steers with the arrow keys. */
  readonly tabStop?: boolean;
  readonly disabled?: boolean;
  /** The `data-testid`; defaults to `row-<title>`. */
  readonly testId?: string;
  readonly onPress: () => void;
  /** Called when the pointer starts hovering the row, so a list can move its highlight with the mouse. */
  readonly onHover?: () => void;
}): ReactElement {
  const { theme } = useEnvironment();
  const metrics = useMetrics();
  const size = dense && !metrics.touch ? "sm" : metrics.button;
  // On cells SyTUI fills a box square: as on a button, the row's fill moves onto a box inside it that
  // draws the corners (round caps on a one-row row, a border on a taller one) in place of a cell of padding.
  const cells = useCellCorners();
  let fillNow = "";
  const self = useRevealSelf(selected);
  const content = (
    <div className={`flex flex-row items-center w-full min-w-0 ${gap(tight ? 1 : 2)}`}>
      <IconSlot top={subtitle !== undefined && !centred}>
        {leading ?? (icon === undefined ? null : <Icon name={icon} />)}
      </IconSlot>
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
          <span className={`truncate ${theme.typography.footnote}`}>{subtitle}</span>
        )}
      </div>
      {accessory}
      {shortcut === undefined ? null : (
        <span className={`shrink-0 ${theme.typography.footnote}`}>{shortcut}</span>
      )}
    </div>
  );
  return (
    <Pressable
      ref={self}
      aria-label={title}
      data-testid={testId ?? `row-${testIdKey(title)}`}
      variant="quiet"
      size={size}
      isDisabled={disabled}
      excludeFromTabOrder={!tabStop}
      onPress={onPress}
      {...(onHover === undefined ? {} : { onHoverStart: onHover })}
      className={({ defaultClassName = "", ...state }) => {
        // Rows sit on cards and menus as often as on the canvas: hover takes the selection tint (a step on
        // every ground) rather than the kit's `secondary`, which is darker than a menu and read as a black bar.
        const states = defaultClassName.replace(
          "data-[hovered]:bg-secondary",
          "data-[hovered]:bg-selected",
        );
        // Centred: under NO_COLOR SyTUI wraps the content in "[ " and " ]", which must meet the words, not a card's padding row.
        const own = `${selected ? "bg-selected" : card ? "bg-raised" : ""} ${states} w-full items-center`;
        if (!cells) return `${own} ${px(tight ? 1 : 2)} ${card ? `rounded-card ${py(1)}` : ""}`;
        const tokens = own.split(/\s+/u);
        fillNow = fillOf(tokens, state);
        return tokens.filter((token) => !ROW_FILL.test(token)).join(" ");
      }}
    >
      {cells
        ? () =>
            size === "sm" ? (
              <Capped
                fill={fillNow}
                radius=""
                pad={px(tight ? 1 : 2)}
                capPad={LESS_ONE_CELL[px(tight ? 1 : 2)] ?? px(tight ? 1 : 2)}
                frame="flex-1"
                className="flex flex-row items-center"
              >
                {content}
              </Capped>
            ) : (
              <Rounded
                fill={fillNow}
                radius={card ? "rounded-card" : "rounded-row"}
                pad={`${px(2)} py-button-y`}
                cellPad={LESS_ONE_CELL[px(2)] ?? px(2)}
                frame="flex-1"
                className="flex flex-row items-center"
              >
                {content}
              </Rounded>
            )
        : content}
    </Pressable>
  );
}

/**
 * The last row of a long list, in place of "type to see more": it shows the next rows. `left` is
 * how many rows are still hidden; nothing is drawn when none are.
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
  quiet = false,
  testId = "search-field",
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
  /** A subtle outline that takes the focus colour, one pixel wide, in a two-row box. */
  readonly quiet?: boolean;
  readonly testId?: string;
}): ReactElement {
  // Zen draws the field as the mock does: an accent search glyph and the typed text on the page, no box.
  const zen = useUiMode() === "zen";
  const { theme } = useEnvironment();
  return (
    <Field
      aria-label={label}
      value={value}
      onChange={onChange}
      {...(onSubmit === undefined ? {} : { onSubmit })}
      autoFocus={autoFocus === true}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.key !== "Escape" || event.modifiers.length > 0) return;
        if (onEscape !== undefined) onEscape();
        else if (value === "") event.target.blur();
      }}
      className="flex flex-col w-full"
    >
      <Group
        {...(zen
          ? { className: "flex flex-row items-center gap-1" }
          : quiet
            ? {
                className:
                  "flex flex-row items-center gap-1 px-2 h-[3rem] bg-canvas rounded-field ring-1 ring-inset ring-border focus-within:ring-focus",
              }
            : {})}
      >
        {zen ? (
          <span className="shrink-0 text-accent">{theme.icons.search}</span>
        ) : (
          <Icon name="search" className="text-subtle" />
        )}
        <Input
          data-testid={testId}
          className={({ defaultClassName }) =>
            `${zen ? "flex-1 min-w-[8ch] bg-canvas" : quiet ? "flex-1 min-w-[8ch] px-2 py-0 text-foreground" : (defaultClassName ?? "")} ${fieldInk(value)}`
          }
          {...(placeholder === undefined ? {} : { placeholder })}
        />
      </Group>
    </Field>
  );
}

export interface Segment {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconId;
}

/** Cells a segment takes: its words, an icon, two columns of padding either side, the tap-target floor. */
const segmentCells = (segment: Segment, minColumns: number): number =>
  Math.max(minColumns, graphemes(segment.label).length + (segment.icon === undefined ? 0 : 3) + 4);

/** The segments split into lines that each fit `width` cells (at least one segment to a line). */
function lines(segments: readonly Segment[], width: number, minColumns: number): Segment[][] {
  const out: Segment[][] = [];
  let used = 0;
  for (const segment of segments) {
    const cells = segmentCells(segment, minColumns);
    const last = out.at(-1);
    if (last === undefined || used + cells > width) {
      out.push([segment]);
      used = cells;
    } else {
      last.push(segment);
      used += cells;
    }
  }
  return out;
}

/**
 * A few exclusive choices side by side; the chosen one is filled. One is always chosen. Choices
 * that do not fit the window's width go on further lines, never off its edge.
 */
export function Segmented({
  segments,
  value,
  onChange,
  label,
  sunk = false,
  compact = false,
  testId,
}: {
  readonly segments: readonly Segment[];
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly label: string;
  /** On a card (surface tone): the control sinks to the canvas colour like a field, so it reads as one control. */
  readonly sunk?: boolean;
  /** A toolbar tab strip: a text row whose fill hugs the label (a cell inset on pixels, a cap on cells), not a full button's height. */
  readonly compact?: boolean;
  /** `<area>-<thing>`: the segments are `<testId>-<segment id>`; defaults to `segment-<label>`. */
  readonly testId?: string;
}): ReactElement {
  const metrics = useMetrics();
  const { columns } = useRenderContext().viewport;
  const rows = lines(segments, columns - 2 * metrics.page, compact ? 0 : metrics.minColumns);
  const cells = useCellCorners();
  // A compact label sits flush, on cells the cap is its inset; a pixel fill takes a cell each side like the mock's.
  const inset = px(compact ? (cells ? 0 : 1) : 2);
  const segmentClass = `flex flex-row items-center justify-center ${gap(1)} ${inset} ${compact ? "" : `min-w-[${metrics.minColumns}ch]`} ${metrics.buttonRows > 1 && !compact ? "py-row-1" : ""} rounded-control text-ink ${compact ? "data-[selected]:bg-selected" : "data-[selected]:bg-accent data-[selected]:text-on-accent"} data-[hovered]:bg-raised data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring`;
  // A one-row segment takes round caps on cells; a three-row one keeps its square fill (a cap is one cell tall).
  const capped = useCappedRow(segmentClass, inset);
  const one = metrics.buttonRows === 1;
  const track = sunk ? "bg-canvas" : "bg-surface";
  return (
    <div className={`flex flex-col ${gapY(0)}`}>
      {rows.map((line) => {
        const group = (
          <ToggleButtonGroup
            aria-label={label}
            selectionMode="single"
            disallowEmptySelection={rows.length === 1}
            selectedKeys={line.some((segment) => segment.id === value) ? [value] : []}
            onSelectionChange={(keys) => {
              const next = [...keys][0];
              if (next !== undefined) onChange(next);
            }}
            className={`flex flex-row shrink-0 self-start ${one && cells ? "" : `${track} rounded-control ${compact ? `${gap(1)} ring-1 ring-inset ring-border` : ""}`}`}
          >
            {line.map((segment) => (
              <ToggleButton
                key={segment.id}
                id={segment.id}
                aria-label={segment.label}
                data-testid={`${testId ?? `segment-${testIdKey(label)}`}-${testIdKey(segment.id)}`}
                className={one ? capped.className : segmentClass}
              >
                {(state) => {
                  const content = (
                    <>
                      {segment.icon === undefined ? null : <Icon name={segment.icon} />}
                      <span>{segment.label}</span>
                    </>
                  );
                  return one
                    ? capped.children(
                        state,
                        content,
                        `flex flex-row items-center justify-center ${gap(1)}`,
                      )
                    : content;
                }}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        );
        const id = line.map((segment) => segment.id).join();
        // On cells the track takes round caps around its segments; the segments cap their own fills.
        return one && cells ? (
          <Capped key={id} fill={track} radius="" pad="" capPad="" frame="shrink-0 self-start">
            {group}
          </Capped>
        ) : (
          <Fragment key={id}>{group}</Fragment>
        );
      })}
    </div>
  );
}
