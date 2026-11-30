import type { ReactElement, RefObject } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import type { SettingDefinition } from "../../config/registry.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useOnCard } from "../../ui/ground.ts";
import { basename } from "node:path";
import { Chip } from "../../ui/surfaces.tsx";
import { bindingName, describeSource, shownValue, show } from "./model.ts";
import type { SettingsPage } from "./state.ts";

function ValueChip({
  value,
  selected,
}: {
  readonly value: unknown;
  readonly selected: boolean;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const sunk = useOnCard();
  const tone =
    value === true
      ? "bg-success-soft text-success"
      : selected
        ? "bg-accent text-on-accent"
        : sunk
          ? "bg-canvas text-ink"
          : "bg-raised text-ink";
  return (
    <span className={`min-w-0 max-w-full truncate px-2 ${theme.radius.control} ${tone}`}>
      {bindingName(value, config.modelRoles.unbound) ?? show(value)}
    </span>
  );
}

/** One setting: label, value and badges, its description, and on the selected row where it is set. */
export function SettingRow({
  page,
  definition,
  selected,
  rowRef,
}: {
  readonly page: SettingsPage;
  readonly definition: SettingDefinition;
  readonly selected: boolean;
  /** Set on the selected row, for the page to scroll it into view. */
  readonly rowRef: RefObject<DirectHandle | null>;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.settingsUi;
  // A phone has no width for a label, a value and its badges side by side: they stack.
  const narrow = useRenderContext().viewport.columns < config.responsive.narrowColumns;
  const pending = useStore(page.state, (s) => s.pending[definition.id]);
  const effective = page.settings.effective(definition);
  const value = shownValue(effective, pending);
  const where = pending === undefined ? describeSource(effective.source) : pending.scope;
  const detail = [
    definition.id,
    `${ui.setIn} ${where}`,
    ...(ui.defaults
      ? [
          `${ui.defaultLabel} ${bindingName(definition.default, config.modelRoles.unbound) ?? show(definition.default)}`,
        ]
      : []),
    ...(definition.type === "integer" ? [`${definition.min}..${definition.max}`] : []),
  ].join("  |  ");
  const ignored = page.settings.problems.filter((problem) => problem.key === definition.id);
  return (
    <div
      className={`flex flex-col px-2 ${selected ? "bg-selected" : ""} ${theme.radius.control}`}
      {...(selected ? { ref: rowRef } : {})}
      onClick={() => page.select(definition.id)}
    >
      {narrow ? (
        <>
          <div className="flex flex-row items-center gap-x-2">
            <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
            <span className={`flex-1 min-w-0 truncate ${theme.typography.strong} text-ink`}>
              {definition.ui.label}
            </span>
          </div>
          <div className="flex flex-row items-center gap-x-2 pl-3">
            <ValueChip value={value} selected={selected} />
            {pending !== undefined && <Chip tone="warning" text={ui.unsaved} />}
            {!definition.hot && <Chip tone="warning" text={ui.restart} />}
          </div>
        </>
      ) : (
        <div className="flex flex-row flex-wrap items-center gap-x-2">
          <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
          <span className={`${theme.typography.strong} text-ink`}>{definition.ui.label}</span>
          <span className="flex-1" />
          {pending !== undefined && <Chip tone="warning" text={ui.unsaved} />}
          {!definition.hot && <Chip tone="warning" text={ui.restart} />}
          <ValueChip value={value} selected={selected} />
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
      {selected && (
        <span className={`pl-3 break-words ${theme.typography.footnote}`}>{detail}</span>
      )}
    </div>
  );
}
