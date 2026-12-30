import { useEffect, useState, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { LibrarySession } from "../runtime/control.ts";
import { Slot } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import type { ClientStore } from "../state/client-store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { useRowHeights } from "../ui/metrics.ts";
import { useNoColor } from "../ui/no-color.ts";
import { useProportionalText } from "./pixel-text.ts";
import {
  ChromeButton,
  Disclosure,
  ListHeading,
  ListRow,
  MoreBelow,
  Muted,
  formatChord,
  gap,
  gapY,
  useMoreBelow,
  useShortcut,
} from "../ui/index.ts";
import { SidebarWorkspace } from "./sidebar-workspace.tsx";
import { CheckpointsGroup } from "./sidebar-checkpoints.tsx";
import { getRecentLoader, useClientSlice, useShellClient } from "./shell-client.ts";

interface SidebarSessionItem {
  readonly id: string;
  readonly title: string;
  readonly updatedAt?: number;
}

export interface SessionSidebarProps {
  readonly app: AppStore;
  readonly client?: ClientStore;
  /** Optional lazy loader for persisted recent sessions; never blocks first paint. */
  readonly loadRecent?: () => Promise<readonly LibrarySession[]>;
  /** Called after picking or creating a session inside a slide-over drawer. */
  readonly onClose?: () => void;
  /** Whether any `sidebar.left` plugin/explorer contributors are currently registered. */
  readonly hasPanels?: boolean;
  /** Reference timestamp for relative time labels (defaults to render-time snapshot). */
  readonly now?: number;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const DAY_MS = 86_400_000;

/** A concise age for the session list: `now`, `12m`, `2h`, `Yesterday`, a weekday, `Last week`, then weeks: `5w`. */
export function formatRelativeAge(at: number | undefined, now: number): string {
  if (at === undefined || !Number.isFinite(at)) return "";
  const diffMs = Math.max(0, now - at);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(diffMs / DAY_MS);
  if (days < 2) return "Yesterday";
  if (days < 7) return WEEKDAYS[new Date(at).getDay()] ?? "";
  return days < 14 ? "Last week" : `${Math.floor(days / 7)}w`;
}

/** When this run last saw each session do something; the library only knows when a session started. */
const lastSeen = new Map<string, number>();
/** When this run first listed each session: the list keeps its order while you switch between rows. */
const firstSeen = new Map<string, number>();

/** Only destinations outside the terminal are listed: the terminal always shows its own notices. */
const CHANNEL_NAMES: Readonly<Record<string, string>> = {
  native: "Desktop",
  ntfy: "Webhook",
  bell: "Bell",
};

function isUserSessionId(id: string): boolean {
  return !id.startsWith("split:") && !id.includes("#");
}

/**
 * Left sessions sidebar: New session button, scrollable session list with filled-row active
 * highlight, collapsible Panels section for `sidebar.left` contributors, and the workspace footer.
 */
export function SessionSidebar({
  app,
  client: explicitClient,
  loadRecent: explicitLoad,
  onClose,
  hasPanels = false,
  now,
}: SessionSidebarProps): ReactElement {
  // The brackets SyTUI draws then take the room the key hint had.
  const noColor = useNoColor();
  // The rows' brackets move their words two cells; what reads without a button moves along.
  const bare = noColor ? "pl-col-2" : "";
  const { theme, config, actions } = useEnvironment();
  const proportional = useProportionalText();
  const { rowNav } = useRowHeights();
  const { columns, rows } = useRenderContext().viewport;
  // A short drawer keeps its rows for the sessions; the docked sidebar has the panels.
  const panelsShown = onClose === undefined || rows >= 24;
  const narrow = columns < config.responsive.narrowColumns;
  const notifications = config.notifications;
  const newKey = useShortcut("session.new") ?? formatChord("ctrl+n");
  const client = useShellClient(app, explicitClient);
  const liveSessions = useClientSlice(client, (state) => state.entities.sessions, undefined);
  const activeId = useClientSlice(client, (state) => state.activeSessionId, undefined);
  const loadRecent = explicitLoad ?? getRecentLoader(app);
  const [recent, setRecent] = useState<readonly SidebarSessionItem[]>([]);
  const more = useMoreBelow();
  const morePanels = useMoreBelow();

  // Populate persisted recent sessions lazily without blocking first paint or polling at idle.
  useEffect(() => {
    if (loadRecent === undefined) return;
    let alive = true;
    const load = async (): Promise<void> => {
      try {
        const list = await loadRecent();
        if (!alive) return;
        setRecent(
          list
            .filter((item) => !item.archived)
            .map((item) => ({
              id: item.id,
              title:
                item.title === null || item.title.trim() === ""
                  ? config.library.untitled
                  : item.title,
              ...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
            })),
        );
      } catch {
        // Offline or unavailable library leaves live sessions intact.
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, [loadRecent, activeId, config.library.untitled]);

  // One row per session: a live one takes its saved title and time from the library; newest first.
  const entries: SidebarSessionItem[] = [];
  const seen = new Set<string>();
  const saved = new Map(recent.map((item) => [item.id, item]));
  const order = new Map<string, number>();
  const addSession = (item: SidebarSessionItem): void => {
    if (seen.has(item.id) || !isUserSessionId(item.id)) return;
    seen.add(item.id);
    if (!firstSeen.has(item.id)) firstSeen.set(item.id, Date.now());
    order.set(item.id, saved.get(item.id)?.updatedAt ?? firstSeen.get(item.id) ?? 0);
    entries.push(item);
  };
  const liveRows = Object.values(liveSessions ?? {});
  if (activeId !== undefined && liveSessions?.[activeId] === undefined) {
    liveRows.unshift({ id: activeId, title: "" } as (typeof liveRows)[number]);
  }
  for (const session of liveRows) {
    const known = saved.get(session.id);
    const seenAt = lastSeen.get(session.id);
    const at = Math.max(known?.updatedAt ?? 0, seenAt ?? 0) || undefined;
    addSession({
      id: session.id,
      title: session.title.trim() !== "" ? session.title : (known?.title ?? "New session"),
      ...(at === undefined ? {} : { updatedAt: at }),
    });
  }
  for (const item of recent) {
    addSession(item);
  }
  entries.sort((x, y) => (order.get(y.id) ?? 0) - (order.get(x.id) ?? 0));
  if (entries.length === 0) {
    entries.push({ id: "current", title: "New session" });
  }

  const resolvedActiveId = activeId ?? entries[0]?.id;
  const activeCursor =
    resolvedActiveId === undefined ? undefined : liveSessions?.[resolvedActiveId]?.cursor;
  useEffect(() => {
    if (resolvedActiveId !== undefined) lastSeen.set(resolvedActiveId, Date.now());
  }, [resolvedActiveId, activeCursor]);
  const referenceNow = now ?? Date.now();

  const handleNewSession = (): void => {
    if (actions.get("session.new") !== undefined) {
      void actions.run("session.new");
    }
    onClose?.();
  };

  const handleSelectSession = (id: string): void => {
    if (id === resolvedActiveId) {
      // Docked, the header carries no title, so pressing the current session renames it.
      if (onClose !== undefined) onClose();
      else if (actions.get("session.rename") !== undefined) void actions.run("session.rename");
      return;
    }
    if (actions.get("session.resume") !== undefined) {
      void actions.run("session.resume", id);
    } else if (client !== undefined) {
      client.switchSession(id);
    }
    onClose?.();
  };

  return (
    <div
      data-testid="session-sidebar"
      aria-label="Sessions"
      className="flex flex-col flex-1 min-h-0 self-stretch -mr-col-1 border-r border-hair bg-surface text-ink"
    >
      <div className="flex flex-col shrink-0 pl-col-1 pt-row-1">
        <ChromeButton
          icon="plus"
          label="New session"
          testId="sidebar-new-session"
          block
          onPress={handleNewSession}
          {...(narrow || noColor ? {} : { keys: newKey })}
        />
      </div>

      {/* Marks stand in column 1 and words in column 4, here and in the panels below. */}
      <div className={`shrink-0 ${bare}`}>
        <div className="pl-col-2">
          <ListHeading>Sessions</ListHeading>
        </div>
      </div>
      <div {...more.track} className="flex flex-col flex-1 min-h-0 overflow-y-auto pixel:pl-col-1">
        {/* Drawn as pixels, the lifted selected row and a focus ring reach half a row above their row:
            the air is inside the scrolling box, which would cut them. */}
        <div className={`shrink-0 pixel:h-row-1 ${proportional ? "h-row-1" : ""}`} />
        {entries.map((entry) => {
          const isSelected = entry.id === resolvedActiveId;
          const age = formatRelativeAge(entry.updatedAt, referenceNow);
          return (
            <div key={entry.id} className="flex flex-col">
              <ListRow
                plain="inset"
                className={rowNav}
                selected={isSelected}
                title={entry.title}
                testId={`sidebar-session-${entry.id}`}
                {...(age === ""
                  ? {}
                  : {
                      accessory: (
                        <Muted size="xs" align="end">
                          {age}
                        </Muted>
                      ),
                    })}
                onPress={() => handleSelectSession(entry.id)}
              >
                {/* Without colour the row draws its mark first, in the mark column: the title stays put. */}
                <div
                  className={`flex flex-col flex-1 min-w-0 ${
                    noColor && isSelected ? "pl-col-1" : "pl-col-3 pixel:pl-col-2"
                  }`}
                >
                  <span className={`truncate text-ink ${theme.typography.body}`}>
                    {entry.title}
                  </span>
                </div>
              </ListRow>
            </div>
          );
        })}
      </div>
      <MoreBelow below={more.below} scroller={more.scroller} />

      {panelsShown && (
        <div
          data-testid="sidebar-left-panels"
          className="flex flex-col shrink-0 max-h-[45%] pixel:-mr-col-1 pixel:pr-col-1 border-t border-hair"
        >
          <div {...morePanels.track} className="flex flex-col min-h-0 overflow-y-auto">
            <div className={`shrink-0 pb-row-1 ${bare}`}>
              <div className="pl-col-2">
                <ListHeading>Panels</ListHeading>
              </div>
            </div>
            <div className={`flex flex-col shrink-0 pb-row-1 ${gapY(1)}`}>
              {hasPanels && (
                <Disclosure
                  title="Sidebar panels"
                  defaultOpen
                  indent={1}
                  testId="sidebar-left-panels-disclosure"
                >
                  <Slot id="sidebar.left" />
                </Disclosure>
              )}
              <CheckpointsGroup app={app} client={client} />
              <Disclosure
                title="Notifications"
                defaultOpen
                indent={1}
                testId="sidebar-notifications"
                badge={notifications.enabled ? undefined : "off"}
              >
                <div className={`flex flex-col pixel:pt-row-1 ${bare}`}>
                  {Object.entries(notifications.channels)
                    .filter(([channel]) => channel in CHANNEL_NAMES)
                    .map(([channel, on]) => (
                      <div
                        key={channel}
                        className={`flex flex-row items-center shrink-0 min-w-0 ${gap(2)}`}
                      >
                        <span className={on ? "text-success" : "text-subtle"}>
                          {config.appearance.ascii ? "*" : "\u25cf"}
                        </span>
                        <span className="flex-1 min-w-0 truncate">{CHANNEL_NAMES[channel]}</span>
                        <Muted size="xs">{on ? "on" : "off"}</Muted>
                      </div>
                    ))}
                </div>
              </Disclosure>
            </div>
          </div>
          <MoreBelow below={morePanels.below} scroller={morePanels.scroller} />
        </div>
      )}
      <SidebarWorkspace app={app} />
    </div>
  );
}
