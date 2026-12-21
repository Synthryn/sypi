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
import { ChoiceMenu } from "../../ui/choice-menu.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Chip, PRESSED } from "../../ui/surfaces.tsx";
import { OnCardProvider } from "../../ui/ground.ts";
import { px } from "../../ui/space.ts";
import { useCellCorners } from "../../ui/rounded.tsx";
import { ValueBox } from "./hairline.tsx";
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
  const choosing = useStore(page.state, (s) => s.choosing && s.selected === definition.id);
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
      <div
        className={`bg-surface text-ink rounded-field ${px(1)} w-[12ch] shrink-0 min-w-0 truncate ${theme.typography.chrome}`}
        data-testid={`settings-value-${definition.id}`}
        onClick={press}
      >
        {text}
      </div>
    ) : (
      <ValueBox
        frame="w-[22ch] shrink-0"
        bg="bg-canvas"
        className={`text-ink ${theme.typography.chrome}`}
        data-testid={`settings-value-${definition.id}`}
        onClick={press}
      >
        <span className="truncate min-w-0">{text}</span>
      </ValueBox>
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
    // As wide as its longest option plus the chevron's room, never under the design's 120px minimum.
    const longest = Math.max(
      text.length,
      ...(definition.options ?? []).map((option) => shownText(definition, option).length),
    );
    const width = `${Math.max(15, longest + 5)}ch`;
    const field = cells ? (
      <div
        className={`bg-raised text-ink rounded-control ${px(1)} shrink-0 flex flex-col min-w-0`}
        style={{ width }}
      >
        {box}
      </div>
    ) : (
      <ValueBox
        frame="shrink-0"
        style={{ width }}
        bg="bg-raised"
        className={`text-ink ${theme.typography.chrome}`}
      >
        {box}
      </ValueBox>
    );
    return (
      <ChoiceMenu
        label={definition.ui.label}
        testId={testId}
        value={String(value)}
        options={(definition.options ?? []).map((id) => ({ id, label: shownText(definition, id) }))}
        open={choosing}
        onOpenChange={(open) => {
          if (open) page.select(definition.id);
          page.choose(open);
        }}
        onChange={(id) => page.set(definition.id, id)}
      >
        {field}
      </ChoiceMenu>
    );
  }
  return (
    <div
      className={`rounded-chip px-chip-x max-w-1/2 min-w-0 truncate ${selected ? "bg-accent text-on-accent" : "bg-overlay text-ink"}`}
      data-testid={`settings-value-${definition.id}`}
      onClick={press}
    >
      {text}
    </div>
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
  const cells = useCellCorners();
  // A phone has no width for a label, a value and its badges side by side: they stack.
  const narrow = useRenderContext().viewport.columns < config.responsive.narrowColumns;
  // With graphics the card's border takes a cell each side: a selected row's tint spans it, as a rule does.
  const inset = narrow ? "px-2" : cells ? "pr-[4ch]" : "-mx-[1ch] pl-[1ch] pr-[5ch]";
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
      className={`flex flex-col ${inset} ${marked ? "bg-selected" : ""} ${PRESSED} rounded-row`}
      {...(selected ? { ref: rowRef, onLayoutChange: onPlaced } : {})}
      data-testid={`settings-row-${definition.id}`}
      onClick={() => {
        page.select(definition.id);
        refocus();
      }}
    >
      <div className="flex flex-row items-center gap-x-2">
        <div className="flex flex-col flex-1 min-w-0 self-start">
          <div className="flex flex-row items-center gap-x-2">
            {marked && <span className="text-accent">{theme.icons.prompt}</span>}
            <span className="min-w-0 break-words text-ink">{definition.ui.label}</span>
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
          <span className={theme.typography.footnote}>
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
        <div className={`${theme.typography.caption} font-medium`} {...textPress}>
          {title(definition)}
        </div>
      )}
      <div
        className={`flex flex-col bg-canvas border border-hair ${first ? "border-t" : "border-t-0"} ${last ? "border-b mb-row-1" : "border-b-0"} ${first ? (last ? "rounded-card" : "rounded-t-card") : last ? "rounded-b-card" : ""} ${px(1)}`}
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
      </div>
    </>
  );
}
