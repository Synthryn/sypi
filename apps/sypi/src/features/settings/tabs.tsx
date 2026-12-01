import { useEffect, useRef, type ReactElement } from "react";
import { type DirectHandle } from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { gap as gapOf, px } from "../../ui/space.ts";
import type { SettingsPage } from "./state.ts";

/** Fourteen tabs would take five rows on a phone: one row steps through them instead. */
export function TabStepper({ page }: { readonly page: SettingsPage }): ReactElement {
  const { theme } = useEnvironment();
  const { page: padding } = useMetrics();
  const tab = useStore(page.state, (s) => s.tab);
  const at = page.tabs.indexOf(tab);
  return (
    <div className={`flex flex-row items-center ${gapOf(1)} ${px(padding)}`}>
      <Button variant="quiet" tabStop={false} label={"\u2039"} onPress={() => page.nextTab(-1)} />
      <span
        className={`flex-1 text-center ${theme.typography.body} ${theme.typography.strong} text-ink`}
      >
        {`${tab}  ${at + 1}/${page.tabs.length}`}
      </span>
      <Button variant="quiet" tabStop={false} label={"\u203a"} onPress={() => page.nextTab(1)} />
    </div>
  );
}

/** The tabs as a list down the left of a wide window; the open tab is filled. */
export function Sidebar({ page }: { readonly page: SettingsPage }): ReactElement {
  const { theme } = useEnvironment();
  const tab = useStore(page.state, (s) => s.tab);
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
        <div
          key={name}
          className={`flex flex-row items-center px-4 truncate ${theme.radius.control} ${name === tab ? "bg-selected text-ink font-semibold" : "text-subtle"}`}
          onClick={() => page.nextTab(page.tabs.indexOf(name) - page.tabs.indexOf(tab))}
        >
          {name}
        </div>
      ))}
    </div>
  );
}
