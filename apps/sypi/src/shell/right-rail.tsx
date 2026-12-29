import { INSET_RING, ROW_FOCUS } from "../ui/surfaces.tsx";
import { useState, useSyncExternalStore, type ReactElement } from "react";
import { Button as Pressable, Tab, TabList, Tabs as SytuiTabs } from "@synthryn/sytui";
import { selectChanges } from "../features/changes/model.ts";
import { selectJobs } from "../features/jobs/model.ts";
import { selectPhases } from "../features/todos/view.tsx";
import type { ResolvedItem } from "../slots/registry.ts";
import { useSlots, useUiMode } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import type { ClientStore } from "../state/client-store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { Icon, MoreBelow, Muted, gap, px, py, useMoreBelow, type TabItem } from "../ui/index.ts";
import { useClientSlice, useShellClient } from "./shell-client.ts";
import { SMALL_CONTROL } from "../ui/control-size.ts";
import { HALF_PAD_Y } from "../ui/space.ts";

export interface RightRailProps {
  readonly app: AppStore;
  readonly client?: ClientStore;
  readonly onClose?: () => void;
  /** Initial active tab id (defaults to the first populated core tab, or `todos`). */
  readonly initialTab?: string;
}

const CORE_TABS = [
  { id: "todos", label: "Todos" },
  { id: "changes", label: "Changes" },
  { id: "jobs", label: "Jobs" },
] as const;

const EXTRA_OWNER_TAB: Readonly<Record<string, { readonly id: string; readonly label: string }>> = {
  outline: { id: "outline", label: "Outline" },
  subagents: { id: "subagents", label: "Subagents" },
  goal: { id: "goal", label: "Goal" },
  "plugin-views": { id: "plugins", label: "Plugins" },
};

const EMPTY_COPY: Readonly<Record<string, string>> = {
  todos: "No todos yet.",
  changes: "No changed files yet.",
  jobs: "No background jobs.",
  outline: "No outline entries yet.",
  subagents: "No active subagents.",
  goal: "No active goal.",
  plugins: "No plugin panels.",
};

function ownerToTab(owner: string): string | undefined {
  if (owner === "todos" || owner === "changes" || owner === "jobs") return owner;
  return EXTRA_OWNER_TAB[owner]?.id;
}

function SlotContribution({ item }: { readonly item: ResolvedItem }): ReactElement | null {
  const render = item.render as (props: unknown) => ReactElement | null;
  return render(undefined);
}

/**
 * Tabbed right sidebar: Todos, Changes and Jobs with their counts, a tab per active Outline,
 * Subagents, Goal or Plugins panel, and any other `sidebar.right` contribution under the tab shown.
 */
export function RightRail({
  app,
  client: explicitClient,
  onClose,
  initialTab,
}: RightRailProps): ReactElement {
  const { theme, config, actions, graphics } = useEnvironment();
  const slots = useSlots();
  const mode = useUiMode();
  const client = useShellClient(app, explicitClient);
  const more = useMoreBelow();
  const [picked, setPicked] = useState<string | undefined>(initialTab);

  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("sidebar.right"),
  );
  const resolved = slots.resolve("sidebar.right", mode);

  const todoCount = useClientSlice(
    client,
    (state) => selectPhases(state).reduce((sum, phase) => sum + phase.items.length, 0),
    0,
  );
  const changeCount = useClientSlice(client, (state) => selectChanges(state).length, 0);
  const jobCount = useClientSlice(client, (state) => selectJobs(state).length, 0);

  const countByTab: Readonly<Record<string, number>> = {
    todos: todoCount,
    changes: changeCount,
    jobs: jobCount,
  };

  // Core tabs are always present; active extra panel contributors add their own tab dynamically.
  const tabItems: TabItem[] = CORE_TABS.map((tab) => {
    const count = countByTab[tab.id] ?? 0;
    const label = tab.id === "jobs" ? config.jobs.title : tab.label;
    return count > 0 ? { id: tab.id, label, count } : { id: tab.id, label };
  });

  const extraAdded = new Set<string>();
  const tabbedByKey = new Map<string, ResolvedItem[]>();
  const fallbackItems: ResolvedItem[] = [];

  for (const item of resolved) {
    const tabId = ownerToTab(item.owner);
    if (tabId === undefined) {
      fallbackItems.push(item);
      continue;
    }
    const existing = tabbedByKey.get(tabId);
    if (existing === undefined) tabbedByKey.set(tabId, [item]);
    else existing.push(item);
    const extraMeta = EXTRA_OWNER_TAB[item.owner];
    if (extraMeta !== undefined && !extraAdded.has(extraMeta.id)) {
      extraAdded.add(extraMeta.id);
      tabItems.push({ id: extraMeta.id, label: extraMeta.label });
    }
  }

  const validTabIds = new Set(tabItems.map((item) => item.id));
  const defaultTab = tabbedByKey.has("todos")
    ? "todos"
    : (tabItems.find((item) => tabbedByKey.has(item.id))?.id ?? "todos");
  const activeTab = picked !== undefined && validTabIds.has(picked) ? picked : defaultTab;
  const activeItems = tabbedByKey.get(activeTab) ?? [];

  const handleClose = (): void => {
    if (onClose !== undefined) onClose();
    else void actions.run("sidebar.right.toggle");
  };

  return (
    <div
      data-testid="right-rail"
      aria-label="Panels"
      className="flex flex-col flex-1 min-h-0 w-full bg-surface text-ink"
    >
      <div className="flex flex-row items-start shrink-0 border-b border-hair">
        <div className="flex-1 min-w-0">
          <SytuiTabs
            selectedKey={activeTab}
            onSelectionChange={(key) => setPicked(String(key))}
            data-testid="right-rail-tabs"
            className={({ defaultClassName }) => `${defaultClassName ?? ""} flex flex-col`}
          >
            <TabList
              aria-label="Panels"
              className={({ defaultClassName }) =>
                // Wrapped, not scrolled: the selected tab is always whole.
                `${defaultClassName ?? ""} flex flex-row flex-wrap items-center`
              }
            >
              {tabItems.map((item) => (
                <Tab
                  key={item.id}
                  id={item.id}
                  textValue={item.label}
                  className={({ isSelected, isHovered }) =>
                    `flex flex-row items-center shrink-0 rounded-control ${px(1)} ${theme.typography.chrome} ${graphics ? INSET_RING : ROW_FOCUS} ${
                      isSelected
                        ? "bg-selected text-ink font-semibold"
                        : isHovered
                          ? "bg-mist text-ink"
                          : "text-subtle"
                    }`
                  }
                >
                  <div className={`flex flex-row items-center ${gap(1)}`}>
                    <span>{item.label}</span>
                    {item.count === undefined ? null : (
                      <span className={theme.typography.caption}>{String(item.count)}</span>
                    )}
                  </div>
                </Tab>
              ))}
            </TabList>
          </SytuiTabs>
        </div>
        <Pressable
          variant="quiet"
          size={SMALL_CONTROL}
          excludeFromTabOrder
          aria-label={config.responsive.closeLabel}
          data-testid="right-rail-close"
          onPress={handleClose}
          className={({ isHovered }) =>
            `flex flex-row items-center justify-center shrink-0 rounded-control ${px(1)} ${
              isHovered ? "bg-danger text-on-accent" : "text-subtle"
            }`
          }
        >
          <Icon name="close" />
        </Pressable>
      </div>

      <div
        {...more.track}
        data-testid={`right-rail-panel-${activeTab}`}
        className={`flex flex-col flex-1 min-h-0 overflow-y-auto ${HALF_PAD_Y}`}
      >
        {activeItems.map((item) => (
          <SlotContribution key={`${item.owner}:${item.kind}`} item={item} />
        ))}
        {fallbackItems.map((item) => (
          <SlotContribution key={`${item.owner}:${item.kind}`} item={item} />
        ))}
        {activeItems.length === 0 && fallbackItems.length === 0 && (
          <div className={`${px(2)} ${py(1)}`}>
            <Muted size="sm">{EMPTY_COPY[activeTab] ?? "Nothing to show."}</Muted>
          </div>
        )}
      </div>
      <MoreBelow below={more.below} scroller={more.scroller} />
    </div>
  );
}
