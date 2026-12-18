import { useEffect, useState, type ReactElement } from "react";
import { Button as Pressable, useRenderContext } from "sytui";
import type { LibrarySession } from "../runtime/control.ts";
import { Slot } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import type { ClientStore } from "../state/client-store.ts";
import { useEnvironment } from "../theme/context.tsx";
import {
  Disclosure,
  Icon,
  IconSlot,
  Kbd,
  ListHeading,
  ListItem,
  MoreBelow,
  Muted,
  formatChord,
  gap,
  px,
  useCellCorners,
  useMoreBelow,
  useShortcut,
} from "../ui/index.ts";
import { HalfRow } from "../ui/zen-box.tsx";
import { SidebarWorkspace } from "./sidebar-workspace.tsx";
import { CheckpointsGroup } from "./sidebar-checkpoints.tsx";
import { getRecentLoader, useClientSlice, useShellClient } from "./shell-client.ts";

export interface SidebarSessionItem {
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

/** A concise age for the session list: `now`, `12m`, `2h`, `Yesterday`, a weekday, then `Last week`. */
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
  return "Last week";
}

/** When this run last saw each session do something; the library only knows when a session started. */
const lastSeen = new Map<string, number>();
/** When this run first listed each session: the list keeps its order while you switch between rows. */
const firstSeen = new Map<string, number>();

/** Only destinations outside the terminal are listed (as in the mockup): the terminal always shows its own notices. */
const CHANNEL_NAMES: Readonly<Record<string, string>> = {
  native: "Desktop",
  ntfy: "Webhook",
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
  const { theme, config, actions } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const narrow = columns < config.responsive.narrowColumns;
  const notifications = config.notifications;
  const newKey = useShortcut("session.new") ?? formatChord("ctrl+n");
  const client = useShellClient(app, explicitClient);
  const liveSessions = useClientSlice(client, (state) => state.entities.sessions, undefined);
  const activeId = useClientSlice(client, (state) => state.activeSessionId, undefined);
  const loadRecent = explicitLoad ?? getRecentLoader(app);
  const [recent, setRecent] = useState<readonly SidebarSessionItem[]>([]);
  const more = useMoreBelow();
  const cells = useCellCorners();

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
      onClose?.();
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
        <Pressable
          variant="quiet"
          size="sm"
          aria-label="New session"
          data-testid="sidebar-new-session"
          onPress={handleNewSession}
          className={({ defaultClassName, isHovered }) =>
            `${defaultClassName ?? ""} flex flex-row items-center justify-center w-full rounded-button min-h-[3rem] ${cells ? "" : "ring-1 ring-inset ring-hair"} ${px(1)} ${gap(1)} ${theme.typography.chrome} text-ink ${
              isHovered ? "bg-selected" : cells ? "bg-mist" : ""
            }`
          }
        >
          <IconSlot>
            <Icon name="plus" />
          </IconSlot>
          <span className="shrink-0 whitespace-nowrap">New session</span>
          {!narrow && <Kbd keys={newKey.toLowerCase()} literal flat />}
        </Pressable>
      </div>

      <ListHeading flush>Sessions</ListHeading>

      <div {...more.track} className="flex flex-col flex-1 min-h-0 overflow-y-auto pl-col-1">
        {/* The mockup centres a label in a highlight two rows tall; the grid has no half rows, so each
            highlight is its row with half a row at each end, drawn by the half blocks of the rows
            between the sessions. Without half blocks (ASCII) the highlight is its row. */}
        {entries.map((entry, index) => {
          const isSelected = entry.id === resolvedActiveId;
          const above = index > 0 && entries[index - 1]?.id === resolvedActiveId;
          const age = formatRelativeAge(entry.updatedAt, referenceNow);
          return (
            <div key={entry.id} className="flex flex-col">
              {!config.appearance.ascii && (
                <HalfRow
                  glyph={isSelected ? "\u2584" : above ? "\u2580" : " "}
                  tone="text-selected"
                />
              )}
              <ListItem
                inset
                className={`pl-col-1 ${config.appearance.ascii ? "min-h-[2rem]" : "rounded-none"}`}
                selected={isSelected}
                title={entry.title}
                testId={`sidebar-session-${entry.id}`}
                {...(age === "" ? {} : { end: <Muted size="xs">{age}</Muted> })}
                onPress={() => handleSelectSession(entry.id)}
              />
            </div>
          );
        })}
        {!config.appearance.ascii && (
          <HalfRow
            glyph={entries[entries.length - 1]?.id === resolvedActiveId ? "\u2580" : " "}
            tone="text-selected"
          />
        )}
      </div>
      <MoreBelow below={more.below} scroller={more.scroller} />

      <div
        data-testid="sidebar-left-panels"
        className="flex flex-col shrink-0 max-h-[45%] -mr-col-1 pr-col-1 border-t border-hair overflow-y-auto"
      >
        <ListHeading>Panels</ListHeading>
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
          className="pt-row-1"
          testId="sidebar-notifications"
          badge={notifications.enabled ? undefined : "off"}
        >
          {Object.entries(notifications.channels)
            .filter(([channel]) => channel in CHANNEL_NAMES)
            .map(([channel, on]) => (
              <div
                key={channel}
                className={`flex flex-row items-center min-h-[2rem] min-w-0 ${px(1)} ${gap(1)}`}
              >
                <span className={on ? "text-success" : "text-subtle"}>
                  {config.appearance.ascii ? "*" : "\u25cf"}
                </span>
                <span className="flex-1 min-w-0 truncate">{CHANNEL_NAMES[channel]}</span>
                <Muted size="xs">{on ? "on" : "off"}</Muted>
              </div>
            ))}
        </Disclosure>
      </div>
      <SidebarWorkspace app={app} />
    </div>
  );
}
