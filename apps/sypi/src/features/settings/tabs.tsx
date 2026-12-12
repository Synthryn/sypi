import { useContext, useEffect, useRef, type ReactElement } from "react";
import { type DirectHandle } from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Refocus } from "../../ui/page-focus.ts";
import { Capped } from "../../ui/rounded.tsx";
import { gap as gapOf, px } from "../../ui/space.ts";
import type { SettingsPage } from "./state.ts";

/** Fourteen tabs would take five rows on a phone: one row steps through them instead. */
export function TabStepper({ page }: { readonly page: SettingsPage }): ReactElement {
  const { theme } = useEnvironment();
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
      <span
        className={`flex-1 text-center ${theme.typography.body} ${theme.typography.strong} text-ink`}
      >
        {`${tab}  ${at + 1}/${page.tabs.length}`}
      </span>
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

/** The tabs as a list down the left of a wide window; the open tab is filled. */
export function Sidebar({ page }: { readonly page: SettingsPage }): ReactElement {
  const tab = useStore(page.state, (s) => s.tab);
  const refocus = useContext(Refocus);
  // A short window lists fewer tabs than there are: the open one (a row each) must stay on screen.
  const list = useRef<DirectHandle>(null);
  const at = page.tabs.indexOf(tab);
  useEffect(() => {
    const room = list.current?.getRect()?.height;
    const top = list.current?.getScroll()?.offset.row;
    if (room === undefined || top === undefined) return;
    if (at < top) list.current?.scrollTo(at);
    else if (at >= top + room) list.current?.scrollTo(at - room + 1);
  }, [at]);
  return (
    <div ref={list} className="flex flex-col shrink-0 overflow-y-auto" style={{ width: "22ch" }}>
      {page.tabs.map((name) => (
        <Capped
          key={name}
          data-testid={`settings-tab-${name.toLowerCase()}`}
          fill={name === tab ? "bg-selected" : ""}
          radius="rounded-row"
          pad="px-4"
          capPad="px-2"
          className={`flex flex-row items-center truncate ${name === tab ? "text-ink font-semibold" : "text-subtle"}`}
          onClick={() => {
            page.nextTab(page.tabs.indexOf(name) - page.tabs.indexOf(tab));
            refocus();
          }}
        >
          {name}
        </Capped>
      ))}
    </div>
  );
}

/** Reset, Revert and Save; each gives the keyboard back to the page's field once pressed. */
export function PageActions({
  page,
  size,
  className,
}: {
  readonly page: SettingsPage;
  readonly size: "compact" | undefined;
  readonly className: string;
}): ReactElement {
  const { config } = useEnvironment();
  const ui = config.settingsUi;
  const refocus = useContext(Refocus);
  // Re-read on every page change: a button with nothing to undo is disabled, never a press that does nothing.
  useStore(page.state, (s) => s);
  const buttons = [
    ["quiet", ui.reset, "reset", () => page.resetSelected(), !page.canReset()],
    ["secondary", ui.revert, "revert", () => page.revert(), !page.canRevert()],
    ["primary", ui.save, "save", () => page.save(), false],
  ] as const;
  return (
    <>
      {buttons.map(([variant, label, id, run, disabled]) => (
        <Button
          key={label}
          testId={`settings-${id}`}
          size={size}
          variant={variant}
          className={className}
          label={label}
          disabled={disabled}
          onPress={() => {
            run();
            refocus();
          }}
        />
      ))}
    </>
  );
}
