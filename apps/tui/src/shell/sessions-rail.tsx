/** @jsxImportSource @sytui/react */
import { Button, GlyphIcon, NavItem, ScrollArea, SearchField, Stack, Text } from "@sytui/react";
import type { ScrollBarModel } from "sytui/ui";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";
import type { SessionRailRow } from "./rails-host.ts";

export const SESSION_GROUPS = ["pinned", "recent"] as const;
export type SessionGroup = (typeof SESSION_GROUPS)[number];

export const SESSION_RAIL_COMMANDS = {
  new: "rail.sessions.new",
  search: "rail.sessions.search",
  customize: "rail.customize",
  collapse: "rail.collapse.left",
  group: (group: SessionGroup) => `rail.group.${group}`,
  open: (key: string) => `rail.session.open.${key}`,
} as const;

/** Rows of fixed chrome above and below the scrolling list: buttons, heading, customize. */
export const SESSIONS_RAIL_CHROME_ROWS = 12;

export interface SessionsRailProps {
  readonly width: number;
  /** `undefined`: the catalogue is unavailable; the rail says so instead of showing an empty list. */
  readonly rows: readonly SessionRailRow[] | undefined;
  readonly collapsedGroups: ReadonlySet<string>;
  readonly scroll: ScrollBarModel;
  readonly canCreate: boolean;
  readonly ascii: boolean;
}

export function splitSessionRows(rows: readonly SessionRailRow[]) {
  return {
    pinned: rows.filter((row) => row.pinned),
    recent: rows.filter((row) => !row.pinned),
  };
}

/** Rows the list region draws: group headers plus the rows of expanded groups. */
export function sessionListRows(
  rows: readonly SessionRailRow[],
  collapsedGroups: ReadonlySet<string>,
): number {
  const groups = splitSessionRows(rows);
  let total = 0;
  for (const group of SESSION_GROUPS) {
    if (groups[group].length === 0) continue;
    total += 1 + (collapsedGroups.has(group) ? 0 : groups[group].length);
  }
  return total;
}

/** The left rail: new/search, the Sessions heading with its collapse control, Pinned and Recent groups. */
export function SessionsRail({
  width,
  rows,
  collapsedGroups,
  scroll,
  canCreate,
  ascii,
}: SessionsRailProps) {
  const groups = rows === undefined ? undefined : splitSessionRows(rows);
  // Below this width the rail drops its horizontal padding so labels are not clipped.
  const narrow = width < 26;
  const outlined = narrow
    ? "row items-center border border-border rounded-md"
    : "row items-center gap-1 border border-border rounded-md px-1";
  return (
    <Stack
      className={`col h-full bg-canvas border-r border-border py-1${narrow ? "" : " px-1"}`}
      direction="column"
      style={{ layout: { width: { kind: "cells", value: width } } }}
    >
      <Stack className="col" direction="column" gap={1}>
        <Stack className={outlined} direction="row">
          <GlyphIcon name="plus" fallback="+" label="new" className="fg-text" />
          <Button
            className="grow min-w-0 border-0 rounded-none justify-start"
            commandId={SESSION_RAIL_COMMANDS.new}
            disabled={!canCreate}
            label="New session"
            variant="ghost"
            {...ONE_ROW_BUTTON}
          >
            New session
          </Button>
        </Stack>
        <SearchField
          commandId={SESSION_RAIL_COMMANDS.search}
          label="Search sessions"
          placeholder={narrow ? "Search…" : "Search sessions…"}
        />
      </Stack>
      <Stack className="row items-center gap-1 px-1 pt-1" direction="row">
        <Stack className="row grow min-w-0" direction="row">
          <Text className="bold fg-heading" text="Sessions" />
        </Stack>
        {rows === undefined ? null : <Text className="fg-muted" text={String(rows.length)} />}
        <Button
          className="border-0 rounded-none fg-muted"
          commandId={SESSION_RAIL_COMMANDS.collapse}
          label="Collapse sessions"
          variant="ghost"
          {...ONE_ROW_BUTTON}
        >
          {ascii ? "<<" : "«"}
        </Button>
      </Stack>
      {groups === undefined ? (
        <Stack className="col grow px-1" direction="column">
          <Text className="fg-muted" text="Sessions unavailable" />
        </Stack>
      ) : rows?.length === 0 ? (
        <Stack className="col grow px-1" direction="column">
          <Text className="fg-muted" text="No sessions yet" />
        </Stack>
      ) : (
        <ScrollArea
          label="sessions"
          className="col grow min-h-0 min-w-0 w-full"
          scrollbar={scroll}
          scrollCommandId="rail.sessions.scroll"
        >
          {SESSION_GROUPS.map((group) => {
            const members = groups[group];
            if (members.length === 0) return null;
            const collapsed = collapsedGroups.has(group);
            const marker = ascii ? (collapsed ? ">" : "v") : collapsed ? "▸" : "▾";
            const title = group === "pinned" ? "Pinned" : "Recent";
            return (
              <Stack key={group} className="col" direction="column" gap={0}>
                <Stack className="row items-center px-1" direction="row" gap={1}>
                  <Button
                    className="grow min-w-0 border-0 rounded-none justify-start fg-muted"
                    commandId={SESSION_RAIL_COMMANDS.group(group)}
                    label={`${collapsed ? "Expand" : "Collapse"} ${title} sessions`}
                    variant="ghost"
                    semantics={{
                      role: "button",
                      name: `${title} sessions`,
                      state: { expanded: !collapsed },
                    }}
                    {...ONE_ROW_BUTTON}
                  >
                    {`${marker} ${title}`}
                  </Button>
                  <Text className="fg-muted" text={String(members.length)} />
                </Stack>
                {collapsed
                  ? null
                  : members.map((row) => (
                      <NavItem
                        key={row.key}
                        commandId={SESSION_RAIL_COMMANDS.open(row.key)}
                        label={`${group === "pinned" ? (ascii ? "* " : "★ ") : ""}${row.title}`}
                        selected={row.selected}
                        {...(row.selected
                          ? {
                              className: "bg-selection",
                              // ui-surface avoids the ghost recipe's selected inversion, which paints the row white.
                              style: { recipe: "ui-surface" as const },
                            }
                          : {})}
                      />
                    ))}
              </Stack>
            );
          })}
        </ScrollArea>
      )}
      <Stack className="col pb-1" direction="column">
        <NavItem
          commandId={SESSION_RAIL_COMMANDS.customize}
          label={narrow ? "Customize" : "Customize sidebar"}
          icon="settings"
          iconFallback="*"
          partStyles={{
            label: { className: "grow min-w-0 truncate text-left fg-muted" },
          }}
        />
      </Stack>
    </Stack>
  );
}
