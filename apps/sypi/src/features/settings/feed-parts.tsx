import { useEffect, type ReactElement, type ReactNode, type RefObject } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import type { SettingDefinition } from "../../config/registry.ts";
import { HintLine } from "../hint-line.tsx";
import type { SettingsKeyEvent } from "./keys.ts";
import { bindingName, describeSource, shownText, shownValue } from "./model.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { SettingsPage } from "./state.ts";

/** Reports its child mounting and leaving: the search field leaves the list when scrolled away and takes the keys back on return. */
export function Mounted({
  onChange,
  children,
}: {
  readonly onChange: (mounted: boolean) => void;
  readonly children: ReactNode;
}): ReactElement {
  useEffect(() => {
    onChange(true);
    return () => onChange(false);
  }, [onChange]);
  return <>{children}</>;
}

/** Keeps the page's keys while the search field is scrolled away: typing goes into the query, which brings the field back. */
export function KeySink({
  sinkRef,
  query,
  page,
  onKeyDown,
}: {
  readonly sinkRef: RefObject<DirectHandle | null>;
  readonly query: string;
  readonly page: SettingsPage;
  readonly onKeyDown: (event: SettingsKeyEvent) => void;
}): ReactElement {
  return (
    <div
      ref={sinkRef}
      tabIndex={0}
      data-testid="settings-keys"
      onKeyDown={(event) => {
        if (event.modifiers.length === 0 && event.key.length === 1) {
          event.preventDefault();
          event.stopPropagation();
          page.setQuery(query + event.key);
        } else onKeyDown(event);
      }}
      className="absolute w-col-1 h-row-1"
    />
  );
}

/**
 * Where the selected setting is set, its default and range, on one line in the top bar. It sits
 * outside the list: a line that opened under the selected row would push every row below it down
 * on each arrow key, and moving that many rows costs the engine most of a second.
 */
function SettingDetail({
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

/** The optional lines under the page: the selected setting's detail, then the key hints. */
export function PageFooter({
  page,
  selected,
  showDetail,
  hints,
  pad,
  roomy,
  hintWidth,
}: {
  readonly page: SettingsPage;
  readonly selected: SettingDefinition | undefined;
  readonly showDetail: boolean;
  readonly hints: string;
  readonly pad: string;
  readonly roomy: boolean;
  readonly hintWidth: number | undefined;
}): ReactElement {
  return (
    <>
      {showDetail && selected !== undefined && (
        <div className={`flex flex-row ${roomy ? "pt-row-1" : ""} ${pad}`}>
          <SettingDetail page={page} definition={selected} />
        </div>
      )}
      {hints !== "" && (
        <div className={`flex flex-row ${pad}`}>
          <HintLine
            hints={hints}
            align="text-left"
            {...(hintWidth === undefined ? {} : { width: hintWidth })}
          />
        </div>
      )}
    </>
  );
}
