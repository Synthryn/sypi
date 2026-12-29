import {
  createContext,
  memo,
  type ComponentProps,
  useContext,
  type ReactElement,
  type RefObject,
} from "react";
import { useRenderContext, type DirectHandle } from "@synthryn/sytui";
import { PageField } from "../page-field.tsx";
import type { SettingDefinition } from "../../config/registry.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { basename } from "node:path";
import { Switch } from "../../ui/fields.tsx";
import { ChoiceMenu } from "../../ui/choice-menu.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { ListRow } from "../../ui/list.tsx";
import { OnCardProvider } from "../../ui/ground.ts";
import { gap, HALF_PAD_BOTTOM, px } from "../../ui/space.ts";
import { useCellCorners } from "../../ui/rounded.tsx";
import { ValueBox } from "./hairline.tsx";
import { Refocus, useTextPress } from "../../ui/page-focus.ts";
import { bindingName, shownValue, shownText } from "./model.ts";
import type { SettingsPage } from "./state.ts";

/** The page's key handling and focus target, for the field a row opens to edit its value in place. */
export const EditField = createContext<{
  readonly fieldRef: RefObject<DirectHandle | null>;
  readonly onKeyDown: ComponentProps<typeof PageField>["onKeyDown"];
}>({ fieldRef: { current: null }, onKeyDown: () => undefined });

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

function ValueControl({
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
  const testId = `settings-value-${definition.id}`;
  const name = `${definition.ui.label}: ${text}`;
  // With graphics the box pads its own value: the row's padding is taken back.
  if (definition.type === "integer")
    return (
      <div className={cells ? "w-[12ch] shrink-0" : "w-[14ch] shrink-0 -mx-col-1"}>
        <ListRow
          testId={testId}
          title={name}
          plain="inset"
          tabStop={false}
          reveal={false}
          className={cells ? "bg-surface rounded-field" : ""}
          onPress={press}
        >
          {cells ? (
            <span className={`min-w-0 truncate text-ink ${theme.typography.chrome}`}>{text}</span>
          ) : (
            <ValueBox
              frame="w-[12ch] shrink-0"
              bg="bg-canvas"
              className={`text-ink ${theme.typography.chrome}`}
            >
              <span className="truncate min-w-0">{text}</span>
            </ValueBox>
          )}
        </ListRow>
      </div>
    );
  if (definition.type === "enum") {
    const box = (
      <div className="flex flex-row flex-1 items-center justify-between min-w-0">
        <span className="truncate min-w-0">{text}</span>
        <Icon name="chevronDown" className="text-subtle" />
      </div>
    );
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
    <div className="max-w-1/2 min-w-0 shrink-0">
      <ListRow
        testId={testId}
        title={name}
        plain="inset"
        tabStop={false}
        reveal={false}
        className={`rounded-chip ${selected ? "bg-primary" : "bg-overlay"}`}
        onPress={press}
      >
        <span className={`min-w-0 truncate ${selected ? "text-on-accent" : "text-ink"}`}>
          {text}
        </span>
      </ListRow>
    </div>
  );
}

const SettingRow = memo(function SettingRow({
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
  const inset = narrow ? px(1) : cells ? "pr-[4ch]" : "-mx-[1ch] pl-[1ch] pr-[5ch]";
  const pending = useStore(page.state, (s) => s.pending[definition.id]);
  const editing = useStore(page.state, (s) => selected && s.editing !== undefined);
  const touched = useStore(page.state, (s) => s.touched);
  const query = useStore(page.state, (s) => s.query);
  const effective = page.settings.effective(definition);
  const value = shownValue(effective, pending);
  // The first row is selected on open but unmarked, as in the design, until a key or click picks one.
  const marked = selected && (touched || query !== "");
  const ignored = page.settings.problems.filter((problem) => problem.key === definition.id);
  const control = !editing && (
    <ValueControl page={page} definition={definition} value={value} selected={selected} />
  );
  const badges = (
    <>
      {pending !== undefined && <Chip tone="warning" text={ui.unsaved} />}
      {!definition.hot && <Chip tone="warning" text={ui.restart} />}
    </>
  );
  const about = (
    <span className={theme.typography.footnote}>
      {ui.descriptions ? definition.description : definition.id}
    </span>
  );
  const pick = (): void => {
    page.select(definition.id);
    refocus();
  };
  // A phone keeps the description at full width, under the value; editing puts its field above it.
  const apart = narrow || editing;
  // On cells the fill stays square: round caps would reach only the first line of the row.
  return (
    <div
      className={`flex flex-col ${inset} ${marked ? "bg-selected" : ""} rounded-row`}
      {...(selected ? { ref: rowRef, onLayoutChange: onPlaced } : {})}
      data-testid={`settings-row-${definition.id}`}
    >
      <div className={`flex flex-row items-center ${gap(1)}`}>
        <div className="flex flex-col flex-1 min-w-0 self-start">
          {/* The name picks the row; Tab stays with the page's key field, whose arrows walk the rows. */}
          <div className="flex flex-col -mx-col-1">
            <ListRow
              title={`Select ${definition.ui.label}`}
              testId={`settings-pick-${definition.id}`}
              plain="inset"
              tabStop={false}
              reveal={false}
              onPress={pick}
            >
              <div className="flex flex-col flex-1 min-w-0">
                <div className={`flex flex-row items-center ${gap(1)}`}>
                  {marked && <span className="text-primary">{theme.icons.prompt}</span>}
                  <span className="min-w-0 break-words text-ink">{definition.ui.label}</span>
                  {!narrow && badges}
                </div>
                {!apart && about}
              </div>
            </ListRow>
          </div>
          {editing && <InlineEdit page={page} definition={definition} />}
        </div>
        {control}
      </div>
      {narrow && (pending !== undefined || !definition.hot) && (
        <div className={`flex flex-row flex-wrap items-center ${gap(1)}`}>{badges}</div>
      )}
      {/* On a phone the description picks the row too: it is most of what there is to tap. */}
      {narrow ? (
        <div className="flex flex-col -mx-col-1">
          <ListRow
            title={ui.descriptions ? definition.description : definition.id}
            testId={`settings-about-${definition.id}`}
            plain="inset"
            tabStop={false}
            reveal={false}
            onPress={pick}
          >
            <div className="flex flex-col flex-1 min-w-0">{about}</div>
          </ListRow>
        </div>
      ) : (
        editing && about
      )}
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
        <div {...textPress}>
          <span className={`${theme.typography.caption} font-medium`}>{title(definition)}</span>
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
                className={`${roomy && at < rows.length - 1 ? HALF_PAD_BOTTOM : ""} ${
                  roomy && (!first || at > 0)
                    ? `border-t border-hair ${cells ? "" : RULE_ACROSS_BORDER}`
                    : ""
                }`}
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
