import { useEffect, type ReactElement, type ReactNode, type RefObject } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import type { SettingDefinition } from "../../config/registry.ts";
import { HintLine } from "../hint-line.tsx";
import type { SettingsKeyEvent } from "./keys.ts";
import { SettingDetail } from "./row.tsx";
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
