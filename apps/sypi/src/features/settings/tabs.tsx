import { useContext, useEffect, useRef, useState, type ReactElement } from "react";
import { type DirectHandle } from "@synthryn/sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Badge,
  Button,
  Kbd,
  ListHeading,
  ListRow,
  Notice,
  Refocus,
  gap as gapOf,
  gapY,
  px,
  useBarRule,
  useMetrics,
  useRevealOnSelect,
} from "../../ui/index.ts";
import { useCellCorners } from "../../ui/rounded.tsx";
import { categorizeTabs, slug } from "./model.ts";
import type { SettingsPage } from "./state.ts";

export function TopBar({
  page,
  narrow,
  browsingSections,
  onBack,
}: {
  readonly page: SettingsPage;
  readonly narrow: boolean;
  readonly browsingSections: boolean;
  readonly onBack: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { frame, rule } = useBarRule();
  // Air above and below the title, so that it sticks neither to the app's header nor to the page,
  // where the window has rows for it. Pixels always keep the lower row: the rule is drawn in it.
  const { tight } = useMetrics();
  const headAir = tight ? "" : "pt-row-1";
  const headPad = tight && rule === null ? "" : "pb-row-1";
  const ui = config.settingsUi;
  const dirtyCount = useStore(page.state, (s) => Object.keys(s.pending).length);
  const canReset = useStore(page.state, () => page.canReset());
  const refocus = useContext(Refocus);
  return (
    <div
      data-testid="settings-topbar"
      className={`flex flex-col shrink-0 ${frame} ${headAir} ${headPad}`}
    >
      <div className={`flex flex-row items-center ${gapOf(1)} pl-col-2 pr-col-1`}>
        {narrow && browsingSections && (
          <Button
            testId="settings-back"
            size="compact"
            variant="quiet"
            tabStop={false}
            label={"\u2190 Back"}
            onPress={() => {
              onBack();
              refocus();
            }}
          />
        )}
        <span
          className={`flex-1 min-w-0 truncate ${theme.typography.body} ${theme.typography.strong} text-ink`}
        >
          {ui.title}
        </span>
        <div className={`flex flex-row items-center shrink-0 ${gapOf(1)}`}>
          {canReset && (
            <Button
              testId="settings-reset"
              size="compact"
              variant="quiet"
              tabStop={false}
              label={ui.reset}
              onPress={() => {
                page.resetSelected();
                refocus();
              }}
            />
          )}
          {dirtyCount > 0 && (
            <Button
              testId="settings-revert"
              size="compact"
              variant="quiet"
              tabStop={false}
              label={ui.revert}
              onPress={() => {
                page.revert();
                refocus();
              }}
            />
          )}
          {dirtyCount > 0 && (
            <Button
              testId="settings-save"
              size="compact"
              variant="primary"
              tabStop={false}
              label={`${ui.save} (${dirtyCount})`}
              onPress={() => {
                page.save();
                refocus();
              }}
            />
          )}
          <Button
            testId="settings-close"
            variant="secondary"
            tabStop={false}
            label={ui.close}
            size="compact"
            className="ring-1 ring-border"
            trailing={narrow ? undefined : <Kbd keys="Esc" literal />}
            onPress={() => page.close()}
          />
        </div>
      </div>
      {/* A narrow window draws the search field up against this bar, where the rule would cross it. */}
      {!narrow && rule}
    </div>
  );
}

export function TabStepper({
  page,
  onBrowseSections,
}: {
  readonly page: SettingsPage;
  readonly onBrowseSections: () => void;
}): ReactElement {
  const { page: padding } = useMetrics();
  const tab = useStore(page.state, (s) => s.tab);
  const at = page.tabs.indexOf(tab);
  const refocus = useContext(Refocus);
  const step = (delta: number): void => {
    page.nextTab(delta);
    refocus();
  };
  return (
    <div
      data-testid="settings-tab-stepper"
      className={`flex flex-row items-center ${gapOf(1)} ${px(padding)}`}
    >
      <Button
        testId="settings-tab-prev"
        variant="quiet"
        tabStop={false}
        label={"\u2039"}
        onPress={() => step(-1)}
      />
      <Button
        testId="settings-tab-browse"
        variant="quiet"
        tabStop={false}
        className="flex-1"
        label={`${tab}  ${at + 1}/${page.tabs.length}`}
        onPress={onBrowseSections}
      />
      <Button
        testId="settings-tab-next"
        variant="quiet"
        tabStop={false}
        label={"\u203a"}
        onPress={() => step(1)}
      />
    </div>
  );
}

/** The section list's width in columns: its longest name and the item padding, so no name is cut short. */
const NAV_COLUMNS = 26;
const NAV_ROW_ROWS = 2;
/** Minimal's list is one column narrower, so its page content starts a column earlier. */
const MINIMAL_NAV_COLUMNS = 25;

export function Sidebar({
  page,
  counts,
  fullWidth = false,
  roomy = false,
  onPicked,
}: {
  readonly page: SettingsPage;
  readonly counts?: Readonly<Record<string, number>>;
  /** A blank row between tabs (the side list always has one). */
  readonly roomy?: boolean;
  readonly fullWidth?: boolean;
  readonly onPicked?: () => void;
}): ReactElement {
  const tab = useStore(page.state, (s) => s.tab);
  const refocus = useContext(Refocus);
  const { theme, config } = useEnvironment();
  const minimal = config.ui.mode === "minimal";
  // With graphics a side-list row is two rows and its pill spans it; on cells the rows stack, as under their heading.
  const cells = useCellCorners();
  const padded = !fullWidth && !cells;
  const activeRef = useRef<DirectHandle>(null);
  // The first reveal runs before the rows are laid out; one redraw after mount reveals a tab opened to directly.
  const [, laidOut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => laidOut(true), 0);
    return () => clearTimeout(timer);
  }, []);
  useRevealOnSelect(activeRef, tab);
  const groups = categorizeTabs(page.tabs);
  return (
    <div
      data-testid="settings-sidebar"
      className={`flex flex-col min-h-0 overflow-y-auto ${
        fullWidth ? "flex-1 min-w-0" : `shrink-0 ${cells ? "" : "pt-row-1"} ${px(1)}`
      }`}
      {...(fullWidth
        ? {}
        : {
            style: {
              width: `${minimal ? MINIMAL_NAV_COLUMNS : NAV_COLUMNS}ch`,
            },
          })}
    >
      {groups.map((group, index) => (
        <div
          key={group.category}
          className={`flex flex-col ${index > 0 && !fullWidth ? "border-t border-hair" : ""}`}
        >
          {fullWidth ? (
            <ListHeading className={index === 0 ? "pt-0" : ""}>{group.category}</ListHeading>
          ) : (
            <div
              className={`${minimal ? px(1) : px(2)} ${index === 0 ? "" : "pt-row-1"} ${cells ? "" : "pb-row-1"} ${theme.typography.caption} font-medium text-subtle`}
            >
              {group.category}
            </div>
          )}
          <div className={`flex flex-col ${gapY(roomy && fullWidth ? 1 : 0)}`}>
            {group.tabs.map((name) => {
              const hits = counts?.[name];
              const selected = name === tab;
              return (
                <div key={name} {...(selected ? { ref: activeRef } : {})} className="flex flex-col">
                  <ListRow
                    testId={`settings-tab-${slug(name)}`}
                    title={name}
                    selected={selected}
                    plain={fullWidth ? "flush" : "inset"}
                    {...(fullWidth
                      ? {}
                      : { className: `pl-col-1 ${padded ? `min-h-[${NAV_ROW_ROWS}rem]` : ""}` })}
                    accessory={
                      hits !== undefined && hits > 0 ? (
                        <Badge tone="muted" testId={`settings-tab-count-${slug(name)}`}>
                          {hits}
                        </Badge>
                      ) : undefined
                    }
                    onPress={() => {
                      page.selectTab(name);
                      onPicked?.();
                      refocus();
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

export function DiscardNotice({ page }: { readonly page: SettingsPage }): ReactElement {
  const { config } = useEnvironment();
  const ui = config.settingsUi;
  const dirtyCount = useStore(page.state, (s) => Object.keys(s.pending).length);
  const refocus = useContext(Refocus);
  return (
    <Notice tone="warning" testId="settings-discard-notice">
      <div className="flex flex-col">
        <span className="break-words text-ink">{`(${dirtyCount}) ${ui.discard}`}</span>
        <div className={`flex flex-row items-center justify-end ${gapOf(1)}`}>
          <Button
            testId="settings-discard-keep"
            size="compact"
            variant="secondary"
            tabStop={false}
            label="Keep editing"
            onPress={() => {
              page.cancelDiscard();
              refocus();
            }}
          />
          <Button
            testId="settings-discard-confirm"
            size="compact"
            variant="destructive"
            tabStop={false}
            label="Discard"
            onPress={() => {
              page.close();
            }}
          />
        </div>
      </div>
    </Notice>
  );
}
