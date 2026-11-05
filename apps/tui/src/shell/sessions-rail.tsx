/** @jsxImportSource @sytui/react */
import { Button, ScrollArea, Stack, Text } from "@sytui/react";
import type { ScrollBarModel } from "sytui/ui";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";
import { RailItem } from "../presentation/ui/rail-item.tsx";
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
export const SESSIONS_RAIL_CHROME_ROWS = 9;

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
  return (
    <Stack
      className="col h-full bg-canvas border-r border-border"
      direction="column"
      gap={0}
      style={{ layout: { width: { kind: "cells", value: width } } }}
    >
      <Stack className="col" direction="column" gap={0}>
        <Stack className="row items-center border border-border rounded-md" direction="row" gap={0}>
          <Button
            className="grow min-w-0"
            commandId={SESSION_RAIL_COMMANDS.new}
            disabled={!canCreate}
            label="New session"
            variant="ghost"
            {...ONE_ROW_BUTTON}
          >
            {`${ascii ? "+" : "＋"} New session`}
          </Button>
        </Stack>
        <Stack className="row items-center border border-border rounded-md" direction="row" gap={0}>
          <Button
            className="grow min-w-0 fg-muted"
            commandId={SESSION_RAIL_COMMANDS.search}
            label="Search sessions"
            variant="ghost"
            {...ONE_ROW_BUTTON}
          >
            {`${ascii ? "/" : "⌕"} Search sessions…`}
          </Button>
        </Stack>
      </Stack>
      <Stack className="row items-center px-1" direction="row" gap={1}>
        <Stack className="row grow min-w-0" direction="row">
          <Text className="bold fg-focus" text="Sessions" />
        </Stack>
        {rows === undefined ? null : <Text className="fg-muted" text={String(rows.length)} />}
        <Button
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
                    className="grow min-w-0"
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
                      <RailItem
                        key={row.key}
                        commandId={SESSION_RAIL_COMMANDS.open(row.key)}
                        label={`${group === "pinned" ? (ascii ? "* " : "★ ") : ""}${row.title}`}
                        selected={row.selected}
                        ascii={ascii}
                      />
                    ))}
              </Stack>
            );
          })}
        </ScrollArea>
      )}
      <Stack className="row px-1" direction="row" gap={1}>
        <Button
          className="grow"
          commandId={SESSION_RAIL_COMMANDS.customize}
          label="Customize sidebar"
          variant="ghost"
          {...ONE_ROW_BUTTON}
        >
          {`${ascii ? "*" : "⚙"} Customize sidebar`}
        </Button>
      </Stack>
    </Stack>
  );
}
