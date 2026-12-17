import {
  createContext,
  memo,
  type ComponentProps,
  useContext,
  type ReactElement,
  type RefObject,
} from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import { PageField } from "../page-field.tsx";
import type { SettingDefinition } from "../../config/registry.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { basename } from "node:path";
import { Switch } from "../../ui/fields.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Chip, PRESSED } from "../../ui/surfaces.tsx";
import { OnCardProvider } from "../../ui/ground.ts";
import { px } from "../../ui/space.ts";
import { Capped, LESS_ONE_CELL, Rounded, useCellCorners } from "../../ui/rounded.tsx";
import { FIELD_ROWS, Hairline } from "./hairline.tsx";
import { Refocus, useTextPress } from "../../ui/page-focus.ts";
import { bindingName, describeSource, shownValue, shownText } from "./model.ts";
import type { SettingsPage } from "./state.ts";

/** The page's key handling and focus target, for the field a row opens to edit its value in place. */
export const EditField = createContext<{
  readonly fieldRef: RefObject<DirectHandle | null>;
  readonly onKeyDown: ComponentProps<typeof PageField>["onKeyDown"];
}>({ fieldRef: { current: null }, onKeyDown: () => undefined });

/** The selected row's value as text, edited where it is shown; Enter keeps it, Esc drops it. */
function InlineEdit({
  page,
  definition,
}: {
  readonly page: SettingsPage;
  readonly definition: SettingDefinition;
}): ReactElement {
  const { fieldRef, onKeyDown } = useContext(EditField);
  const text = useStore(page.state, (s) => s.editing ?? "");
  const error = useStore(page.state, (s) => page.editError(s));
  return (
    <div className="flex flex-col">
      <div className="flex flex-row">
        <PageField
          testId="settings-edit"
          fieldRef={fieldRef}
          fieldKey="edit"
          icon="prompt"
          placeholder=""
          rows={definition.type === "object" ? 4 : undefined}
          value={text}
          onChange={(value) => page.setEditText(value)}
          onKeyDown={onKeyDown}
        />
      </div>
      {error !== undefined && <span className="text-danger">{error}</span>}
    </div>
  );
}

function ValueChip({
  page,
  definition,
  value,
  selected,
}: {
  readonly page: SettingsPage;
  readonly definition: SettingDefinition;
  readonly value: unknown;
  readonly selected: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const cells = useCellCorners();
  const refocus = useContext(Refocus);
  // The value is the control: a click does what Enter does on its row.
  const press = (): void => {
    page.select(definition.id);
    page.activate();
    refocus();
  };
  // A switch for a boolean (its own track says on or off, never `true`/`false` text).
  if (definition.type === "boolean")
    return (
      <Switch
        label={definition.ui.label}
        hideLabel
        testId={`settings-value-${definition.id}`}
        checked={value === true}
        onChange={press}
      />
    );
  const text =
    page.nameOf(definition, value) ??
    bindingName(value, config.modelRoles.unbound) ??
    shownText(definition, value);
  // A number sits in a hairline-bordered box with no fill, like the search field. On cells a border
  // costs a row each side, so there it stays the one-row filled input.
  if (definition.type === "integer")
    return cells ? (
      <Capped
        fill="bg-surface text-ink"
        radius="rounded-field"
        pad={px(1)}
        capPad={px(1)}
        frame="w-[12ch] shrink-0"
        className={`min-w-0 truncate ${theme.typography.chrome}`}
        data-testid={`settings-value-${definition.id}`}
        onClick={press}
      >
        {text}
      </Capped>
    ) : (
      <Hairline frame="w-[22ch] shrink-0">
        <Rounded
          fill="bg-canvas text-ink"
          radius="rounded-field"
          style={{ height: `${FIELD_ROWS.value}rem` }}
          pad={px(1)}
          cellPad={px(1)}
          frame="w-full"
          className={`flex flex-col min-w-0 truncate justify-center ${theme.typography.chrome}`}
          data-testid={`settings-value-${definition.id}`}
          onClick={press}
        >
          {text}
        </Rounded>
      </Hairline>
    );
  // A choice is a select box: its value and a chevron on the overlay fill, hairline-bordered like a number.
  if (definition.type === "enum") {
    const box = (
      <div className="flex flex-row flex-1 items-center justify-between min-w-0">
        <span className="truncate min-w-0">{text}</span>
        <Icon name="chevronDown" className="text-subtle" />
      </div>
    );
    const testId = `settings-value-${definition.id}`;
    return cells ? (
      <Capped
        fill="bg-overlay text-ink"
        radius="rounded-control"
        pad={px(1)}
        capPad={px(1)}
        frame="w-[18ch] shrink-0"
        className="flex flex-col min-w-0"
        data-testid={testId}
        onClick={press}
      >
        {box}
      </Capped>
    ) : (
      <Hairline frame="w-[18ch] shrink-0">
        <Rounded
          fill="bg-overlay text-ink"
          radius="rounded-control"
          style={{ height: `${FIELD_ROWS.value}rem` }}
          pad={px(1)}
          cellPad={px(1)}
          frame="w-full"
          className={`flex flex-col justify-center min-w-0 ${theme.typography.chrome}`}
          data-testid={testId}
          onClick={press}
        >
          {box}
        </Rounded>
      </Hairline>
    );
  }
  return (
    <Capped
      fill={selected ? "bg-accent text-on-accent" : "bg-overlay text-ink"}
      radius="rounded-chip"
      pad="px-chip-x"
      capPad={LESS_ONE_CELL["px-chip-x"] ?? ""}
      frame="max-w-1/2"
      className="min-w-0 truncate"
      data-testid={`settings-value-${definition.id}`}
      onClick={press}
    >
      {text}
    </Capped>
  );
}

/**
 * Where the selected setting is set, its default and range, on one line in the top bar. It sits
 * outside the list: a line that opened under the selected row would push every row below it down
 * on each arrow key, and moving that many rows costs the engine most of a second.
 */
export function SettingDetail({
  page,
  definition,
}: {
  readonly page: SettingsPage;
  readonly definition: SettingDefinition;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.settingsUi;
  const pending = useStore(page.state, (s) => s.pending[definition.id]);
  const effective = page.settings.effective(definition);
  const parents = page.settings.parentConfigFiles;
  const where = pending === undefined ? describeSource(effective.source, parents) : pending.scope;
  const value = shownValue(effective, pending);
  const detail = [
    // A value shown by its name keeps its id here, the word a config file uses.
    page.nameOf(definition, value) === undefined
      ? definition.id
      : `${definition.id} = ${String(value)}`,
    `${ui.setIn} ${where}`,
    ...(ui.defaults
      ? [
          `${ui.defaultLabel} ${bindingName(definition.default, config.modelRoles.unbound) ?? shownText(definition, definition.default)}`,
        ]
      : []),
    ...(definition.type === "integer" ? [`${definition.min}..${definition.max}`] : []),
    ...(parents.length > 0 ? [`${ui.parentFiles} ${parents.join(", ")}`] : []),
  ].join(" · ");
  return <span className={`flex-1 min-w-0 truncate ${theme.typography.footnote}`}>{detail}</span>;
}

/** One setting: label, value and badges, and its description. */
export const SettingRow = memo(function SettingRow({
  page,
  definition,
  selected,
  rowRef,
  onPlaced,
}: {
  readonly page: SettingsPage;
  readonly definition: SettingDefinition;
  readonly selected: boolean;
  /** Set on the selected row, for the page to scroll it into view. */
  readonly rowRef: RefObject<DirectHandle | null>;
  /** The selected row was laid out, which is when it can be scrolled into view. */
  readonly onPlaced: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const refocus = useContext(Refocus);
  const ui = config.settingsUi;
  // A phone has no width for a label, a value and its badges side by side: they stack.
  const narrow = useRenderContext().viewport.columns < config.responsive.narrowColumns;
  const pending = useStore(page.state, (s) => s.pending[definition.id]);
  const editing = useStore(page.state, (s) => selected && s.editing !== undefined);
  const touched = useStore(page.state, (s) => s.touched);
  const query = useStore(page.state, (s) => s.query);
  const effective = page.settings.effective(definition);
  const value = shownValue(effective, pending);
  // The first row is selected on open but unmarked, as in the design, until a key or click picks one.
  const marked = selected && (touched || query !== "");
  const ignored = page.settings.problems.filter((problem) => problem.key === definition.id);
  // On cells the selected fill stays square: a row of several lines has no row of padding to give a
  // corner border, and round caps reach only its first line.
  return (
    <div
      className={`flex flex-col ${narrow ? "px-2" : "pr-col-2"} ${marked ? "bg-mist" : ""} ${PRESSED} rounded-row`}
      {...(selected ? { ref: rowRef, onLayoutChange: onPlaced } : {})}
      data-testid={`settings-row-${definition.id}`}
      onClick={() => {
        page.select(definition.id);
        refocus();
      }}
    >
      <div className="flex flex-row items-center gap-x-2">
        <div className="flex flex-col flex-1 min-w-0">
          <div className="flex flex-row items-center gap-x-2">
            <span className="text-accent">{marked ? theme.icons.prompt : " "}</span>
            <span className="flex-1 min-w-0 break-words text-ink">{definition.ui.label}</span>
            {!narrow && pending !== undefined && <Chip tone="warning" text={ui.unsaved} />}
            {!narrow && !definition.hot && <Chip tone="warning" text={ui.restart} />}
            {narrow && !editing && (
              <ValueChip page={page} definition={definition} value={value} selected={selected} />
            )}
          </div>
          {editing && <InlineEdit page={page} definition={definition} />}
          {narrow && (pending !== undefined || !definition.hot) && (
            <div className="flex flex-row flex-wrap items-center gap-x-2">
              {pending !== undefined && <Chip tone="warning" text={ui.unsaved} />}
              {!definition.hot && <Chip tone="warning" text={ui.restart} />}
            </div>
          )}
          <span className={`pl-col-2 ${theme.typography.footnote}`}>
            {ui.descriptions ? definition.description : definition.id}
          </span>
        </div>
        {!narrow && !editing && (
          <ValueChip page={page} definition={definition} value={value} selected={selected} />
        )}
      </div>
      {ignored.map((problem) => (
        <div key={`${problem.file}:${problem.line ?? 0}`} className="flex flex-row">
          <Chip
            tone="warning"
            text={`${basename(problem.file)}${problem.line === undefined ? "" : `:${problem.line}`} ${problem.message}`}
          />
        </div>
      ))}
    </div>
  );
});

/** With graphics the card's border takes a cell each side of its content: a rule spans it to meet the border. */
const RULE_ACROSS_BORDER = "-mx-[1ch] px-[1ch]";

/**
 * One slice of a group's card: the slices of a group stack into one card, the first with the
 * group's name. Cells draw its corners on the first and last slices.
 */
export function SettingCard({
  page,
  rows,
  first,
  last,
  roomy,
  title,
  selected,
  rowRef,
  onPlaced,
}: {
  readonly page: SettingsPage;
  readonly rows: readonly SettingDefinition[];
  readonly first: boolean;
  readonly last: boolean;
  /** Rules between the settings of a card. */
  readonly roomy: boolean;
  readonly title: (definition: SettingDefinition) => string;
  readonly selected: SettingDefinition | undefined;
  readonly rowRef: RefObject<DirectHandle | null>;
  readonly onPlaced: () => void;
}): ReactElement | null {
  const { theme } = useEnvironment();
  const cells = useCellCorners();
  // A click on the card's title or the room between its rows blurs everything; the keys go back to the page.
  const textPress = useTextPress(useContext(Refocus));
  const definition = rows[0];
  if (definition === undefined) return null;
  return (
    <>
      {first && (
        <div className={`${theme.typography.footnote} ${theme.typography.strong}`} {...textPress}>
          {title(definition)}
        </div>
      )}
      <Rounded
        fill="bg-canvas"
        outline="border-hair"
        edges={first ? (last ? "all" : "top") : last ? "bottom" : "middle"}
        radius={first ? (last ? "rounded-card" : "rounded-t-card") : last ? "rounded-b-card" : ""}
        frame={last ? "mb-row-1" : ""}
        className="flex flex-col"
        pad=""
        cellPad={px(1)}
        {...textPress}
      >
        <OnCardProvider value>
          <div className="flex flex-col">
            {rows.map((row, at) => (
              <div
                key={row.id}
                className={
                  roomy && (!first || at > 0)
                    ? `border-t border-hair ${cells ? "" : RULE_ACROSS_BORDER}`
                    : ""
                }
              >
                <SettingRow
                  page={page}
                  definition={row}
                  selected={row === selected}
                  rowRef={rowRef}
                  onPlaced={onPlaced}
                />
              </div>
            ))}
          </div>
        </OnCardProvider>
      </Rounded>
    </>
  );
}
