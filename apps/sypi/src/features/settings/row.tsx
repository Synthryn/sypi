import { memo, useContext, type ReactElement, type RefObject } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import type { SettingDefinition } from "../../config/registry.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { basename } from "node:path";
import { Chip } from "../../ui/surfaces.tsx";
import { Refocus } from "../../ui/page-focus.ts";
import { bindingName, describeSource, shownValue, shownText } from "./model.ts";
import type { SettingsPage } from "./state.ts";

function ValueChip({
  definition,
  value,
  selected,
}: {
  readonly definition: SettingDefinition;
  readonly value: unknown;
  readonly selected: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const tone =
    value === true
      ? "bg-success-soft text-ink"
      : selected
        ? "bg-accent text-on-accent"
        : "bg-overlay text-ink";
  return (
    <span className={`min-w-0 max-w-1/2 truncate px-chip-x rounded-chip ${tone}`}>
      {bindingName(value, config.modelRoles.unbound) ?? shownText(definition, value)}
    </span>
  );
}

/**
 * Where the selected setting is set, its default and range. It sits outside the list: a line that
 * opened under the selected row would push every row below it down on each arrow key, and moving
 * that many rows costs the engine most of a second.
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
  const detail = [
    definition.id,
    `${ui.setIn} ${where}`,
    ...(ui.defaults
      ? [
          `${ui.defaultLabel} ${bindingName(definition.default, config.modelRoles.unbound) ?? shownText(definition, definition.default)}`,
        ]
      : []),
    ...(definition.type === "integer" ? [`${definition.min}..${definition.max}`] : []),
  ].join("  |  ");
  return (
    <div className="flex flex-col">
      <span className={`break-words ${theme.typography.footnote}`}>{detail}</span>
      {parents.length > 0 && (
        <span className={`break-words ${theme.typography.footnote}`}>
          {`${ui.parentFiles} ${parents.join(", ")}`}
        </span>
      )}
    </div>
  );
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
  const effective = page.settings.effective(definition);
  const value = shownValue(effective, pending);
  const ignored = page.settings.problems.filter((problem) => problem.key === definition.id);
  return (
    <div
      className={`flex flex-col ${narrow ? "px-2" : "px-4"} ${selected ? "bg-selected" : ""} rounded-row`}
      {...(selected ? { ref: rowRef, onLayoutChange: onPlaced } : {})}
      data-testid={`settings-row-${definition.id}`}
      onClick={() => {
        page.select(definition.id);
        refocus();
      }}
    >
      <div className="flex flex-row items-center gap-x-2">
        <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
        <span className={`flex-1 min-w-0 break-words ${theme.typography.strong} text-ink`}>
          {definition.ui.label}
        </span>
        {!narrow && pending !== undefined && <Chip tone="warning" text={ui.unsaved} />}
        {!narrow && !definition.hot && <Chip tone="warning" text={ui.restart} />}
        <ValueChip definition={definition} value={value} selected={selected} />
      </div>
      {narrow && (pending !== undefined || !definition.hot) && (
        <div className="flex flex-row flex-wrap items-center gap-x-2 pl-3">
          {pending !== undefined && <Chip tone="warning" text={ui.unsaved} />}
          {!definition.hot && <Chip tone="warning" text={ui.restart} />}
        </div>
      )}
      <span className={`pl-3 ${theme.typography.footnote}`}>
        {ui.descriptions ? definition.description : definition.id}
      </span>
      {ignored.map((problem) => (
        <div key={`${problem.file}:${problem.line ?? 0}`} className="pl-3 flex flex-row">
          <Chip
            tone="warning"
            text={`${basename(problem.file)}${problem.line === undefined ? "" : `:${problem.line}`} ${problem.message}`}
          />
        </div>
      ))}
    </div>
  );
});
