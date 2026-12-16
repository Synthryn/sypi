import { useContext, useRef, type ReactElement } from "react";
import { Button as Pressable, type DirectHandle } from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Badge,
  Button,
  Kbd,
  ListHeading,
  ListItem,
  Notice,
  Refocus,
  gap as gapOf,
  gapY,
  px,
  useMetrics,
  useRevealOnSelect,
} from "../../ui/index.ts";
import { useCellCorners } from "../../ui/rounded.tsx";
import { categorizeTabs, slug } from "./model.ts";
import type { SettingsPage } from "./state.ts";

/** Top screen chrome bar: Settings title left, Revert + Save (N) when dirty + Close [esc] right. */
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
  const cells = useCellCorners();
  const { page: padding } = useMetrics();
  const ui = config.settingsUi;
  const dirtyCount = useStore(page.state, (s) => Object.keys(s.pending).length);
  const refocus = useContext(Refocus);
  return (
    <div data-testid="settings-topbar" className="flex flex-col shrink-0 border-b border-hair">
      <div className={`flex flex-row items-center ${gapOf(1)} ${px(padding)}`}>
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
          <Pressable
            variant="quiet"
            size="sm"
            aria-label={ui.close}
            data-testid="settings-close"
            excludeFromTabOrder
            onPress={() => page.close()}
            className={({ defaultClassName, isHovered }) =>
              `${defaultClassName ?? ""} flex flex-row items-center justify-center rounded-button ${cells ? "border border-hair" : "ring-1 ring-hair"} ${px(1)} ${gapOf(1)} ${theme.typography.chrome} text-ink ${isHovered ? "bg-mist" : ""}`
            }
          >
            <span className="shrink-0 whitespace-nowrap">{ui.close}</span>
            {!narrow && <Kbd keys="esc" literal flat />}
          </Pressable>
        </div>
      </div>
    </div>
  );
}

/** Narrow-viewport section stepper: steps through tabs on one row or opens the categorized list. */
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
const NAV_COLUMNS = 27;

/** Categorized sidebar of all Settings tabs with tinted selected row and optional search hit counts. */
export function Sidebar({
  page,
  counts,
  fullWidth = false,
  roomy = false,
  onPicked,
}: {
  readonly page: SettingsPage;
  readonly counts?: Readonly<Record<string, number>>;
  /** A blank row between tabs. */
  readonly roomy?: boolean;
  readonly fullWidth?: boolean;
  readonly onPicked?: () => void;
}): ReactElement {
  const tab = useStore(page.state, (s) => s.tab);
  const refocus = useContext(Refocus);
  const { theme } = useEnvironment();
  const list = useRef<DirectHandle>(null);
  const activeRef = useRef<DirectHandle>(null);
  useRevealOnSelect(list, activeRef, tab);
  const groups = categorizeTabs(page.tabs);
  return (
    <div
      ref={list}
      data-testid="settings-sidebar"
      className={`flex flex-col min-h-0 overflow-y-auto ${
        fullWidth ? "flex-1 min-w-0" : "shrink-0"
      }`}
      {...(fullWidth ? {} : { style: { width: `${NAV_COLUMNS}ch` } })}
    >
      {groups.map((group, index) => (
        <div
          key={group.category}
          className={`flex flex-col ${gapY(roomy ? 1 : 0)} ${index > 0 && !fullWidth ? "border-t border-hair" : ""}`}
        >
          {fullWidth ? (
            <ListHeading className={index === 0 ? "pt-0" : ""}>{group.category}</ListHeading>
          ) : (
            <div
              className={`${fullWidth ? "" : px(1)} ${index === 0 ? "" : "pt-row-1"} ${theme.typography.caption} font-medium text-subtle`}
            >
              {group.category}
            </div>
          )}
          {group.tabs.map((name) => {
            const hits = counts?.[name];
            const selected = name === tab;
            return (
              <div
                key={name}
                {...(selected && activeRef ? { ref: activeRef } : {})}
                className="flex flex-col"
              >
                <ListItem
                  testId={`settings-tab-${slug(name)}`}
                  title={name}
                  selected={selected}
                  end={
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
      ))}
    </div>
  );
}

/** Clear discard confirmation shown on first Esc/Close when unsaved changes exist. */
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
