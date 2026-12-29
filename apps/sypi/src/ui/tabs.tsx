import type { ReactElement } from "react";
import { Tab, TabList, Tabs } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { IconButton } from "./button.tsx";
import { useMetrics } from "./metrics.ts";
import { gap, px } from "./space.ts";
import { INSET_RING, ROW_FOCUS } from "./surfaces.tsx";

export interface TabItem {
  readonly id: string;
  readonly label: string;
  /** How many things the tab holds, shown after its words. */
  readonly count?: number;
  /** Makes the tab closable: a close mark inside it, and Delete or Backspace while it has the focus. */
  readonly close?: { readonly label: string; readonly run: () => void };
}

/** One tab's content: its words and, when closable, its close mark. */
function TabBody({
  item,
  testId,
  onOpen,
  shrinks,
}: {
  readonly item: TabItem;
  readonly testId: string;
  readonly onOpen: ((id: string) => void) | undefined;
  /** An unselected tab of a one-row strip: its words are cut to make room. */
  readonly shrinks: boolean;
}): ReactElement {
  const metrics = useMetrics();
  const { theme } = useEnvironment();
  return (
    <div
      data-testid={`${testId}-${item.id}`}
      {...(onOpen === undefined ? {} : { onPointerUp: () => onOpen(item.id) })}
      className={`flex flex-row items-center justify-center min-w-0 ${shrinks ? "shrink" : ""} ${gap(1)} ${px(item.close === undefined ? 2 : 1)} ${shrinks ? "" : `min-w-[${metrics.minColumns}ch]`} min-h-[${metrics.touch ? metrics.buttonRows : 1}rem]`}
    >
      <span className={shrinks ? "shrink min-w-0 truncate" : "shrink-0"}>{item.label}</span>
      {item.count === undefined ? null : (
        <span className={`shrink-0 ${theme.typography.caption}`}>{String(item.count)}</span>
      )}
      {item.close !== undefined && (
        // A press goes to the nearest element with a pointer handler: this one keeps a release on the
        // close mark from the tab's own, which would open the tab it closes.
        <div className="flex shrink-0" onPointerUp={() => undefined}>
          <IconButton
            icon="close"
            variant="quiet"
            size="compact"
            tabStop={false}
            testId={`${testId}-close-${item.id}`}
            label={item.close.label}
            onPress={item.close.run}
          />
        </div>
      )}
    </div>
  );
}

/**
 * The app's tab strip: one tab stop, arrow keys, Home and End move and select. Tabs that do not fit
 * the pane wrap to another row; in a strip that must stay one row (`oneRow`) the other tabs' words
 * are cut instead, so the selected one is always whole.
 */
export function TabStrip({
  items,
  selected,
  onSelect,
  onOpen,
  label,
  testId,
  className = "",
  oneRow = false,
}: {
  readonly items: readonly TabItem[];
  readonly selected: string;
  readonly onSelect: (id: string) => void;
  /** A press or Enter on a tab, after it is selected: move on to what it shows. */
  readonly onOpen?: (id: string) => void;
  /** The accessible name of the strip. */
  readonly label: string;
  /** `<area>-<thing>`: the tabs are `<testId>-<tab id>`. */
  readonly testId: string;
  /** Places the strip in its row. */
  readonly className?: string;
  /** For a strip over content that needs the rows. */
  readonly oneRow?: boolean;
}): ReactElement {
  const { theme, graphics } = useEnvironment();
  return (
    <div
      data-testid={testId}
      className={`flex flex-col min-w-0 ${className}`}
      onKeyDown={(event) => {
        // Selection follows the focus, so the focused tab is the selected one.
        if (event.key === "Enter") onOpen?.(selected);
        if (event.key !== "Delete" && event.key !== "Backspace") return;
        const close = items.find((item) => item.id === selected)?.close;
        if (close === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        close.run();
      }}
    >
      <Tabs
        selectedKey={selected}
        onSelectionChange={(key) => onSelect(String(key))}
        className={() => "flex flex-col min-w-0"}
      >
        <TabList
          aria-label={label}
          className={() => `flex flex-row min-w-0 ${oneRow ? "" : "flex-wrap"} ${gap(1)}`}
        >
          {items.map((item) => (
            <Tab
              key={item.id}
              id={item.id}
              textValue={item.label}
              aria-label={item.label}
              className={({ isSelected, isHovered }) =>
                `flex flex-row rounded-control ${oneRow && !isSelected ? "shrink min-w-0 overflow-hidden" : "shrink-0"} ${theme.typography.chrome} ${graphics ? INSET_RING : ROW_FOCUS} ${
                  isSelected
                    ? "bg-selected text-ink font-semibold"
                    : isHovered
                      ? "bg-mist text-ink"
                      : "text-subtle"
                }`
              }
            >
              <TabBody
                item={item}
                testId={testId}
                onOpen={onOpen}
                shrinks={oneRow && item.id !== selected}
              />
            </Tab>
          ))}
        </TabList>
      </Tabs>
    </div>
  );
}
