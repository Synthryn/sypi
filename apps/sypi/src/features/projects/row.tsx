import { homedir } from "node:os";
import type { ReactElement } from "react";
import type { ProjectsConfig } from "../../config/domains/projects.ts";
import type { HomeConfig } from "../../config/domains/home.ts";
import { IconButton } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { gap } from "../../ui/space.ts";
import { Chip } from "../../ui/surfaces.tsx";
import { fill } from "../session-commands/model.ts";
import { ago } from "../home/cards.tsx";
import type { ProjectRow } from "./model.ts";

const home = homedir();

/** The folder with the home folder written `~`. */
export const shortPath = (path: string): string =>
  path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

/** The line under a project's name: where it is (room allowing), its branch, sessions and age. */
export function detailOf(
  row: ProjectRow,
  words: ProjectsConfig["text"],
  homeText: HomeConfig["text"],
  now: number,
  withPath: boolean,
): string {
  const sessions =
    row.sessions === 0
      ? undefined
      : row.sessions === 1
        ? words.session
        : fill(words.sessions, { count: String(row.sessions) });
  const branch =
    row.info === undefined
      ? undefined
      : !row.info.exists
        ? words.missing
        : (row.info.branch ?? words.noRepo);
  return [
    withPath
      ? shortPath(row.path.slice(0, row.path.length - row.name.length - 1) || "/")
      : undefined,
    branch,
    sessions,
    ago(row.at, now, homeText),
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
}

export interface ProjectActions {
  readonly pin: () => void;
  readonly newTab: () => void;
  readonly remove: () => void;
}

/**
 * One project: the kit's list row (tap or Enter opens it here). Wide windows put icon buttons for
 * pin, a new tab and removing at its end; narrow ones put one `more` button there that opens the
 * same three as a strip of large targets under the row. No `actions` leaves the row alone.
 */
export function ProjectItem({
  row,
  detail,
  selected,
  words,
  actions,
  narrow = false,
  expanded = false,
  toggle,
  open,
}: {
  readonly row: ProjectRow;
  readonly detail: string;
  readonly selected: boolean;
  readonly words: ProjectsConfig["text"];
  readonly actions?: ProjectActions;
  readonly narrow?: boolean;
  readonly expanded?: boolean;
  readonly toggle?: () => void;
  readonly open: () => void;
}): ReactElement {
  const buttons =
    actions === undefined
      ? null
      : (
          [
            ["pin", row.pinned ? words.unpin : words.pin, actions.pin],
            ["tab", words.newTab, actions.newTab],
            ["trash", words.remove, actions.remove],
          ] as const
        ).map(([icon, label, press]) => (
          <IconButton
            key={icon}
            icon={icon}
            variant="quiet"
            tabStop={false}
            label={`${label} ${row.name}`}
            onPress={press}
            {...(narrow ? { className: "flex-1" } : {})}
          />
        ));
  return (
    <div className="flex flex-col">
      <div className={`flex flex-row items-center ${gap(0)}`}>
        <div className="flex flex-col flex-1 min-w-0">
          <ListRow
            icon={row.pinned ? "pin" : "workspace"}
            title={row.name}
            subtitle={detail}
            selected={selected}
            tabStop={false}
            {...(row.current ? { accessory: <Chip tone="accent" text={words.current} /> } : {})}
            onPress={open}
          />
        </div>
        {actions === undefined ? null : narrow ? (
          <IconButton
            icon="more"
            variant="quiet"
            tabStop={false}
            label={`${words.actions} ${row.name}`}
            onPress={toggle ?? (() => undefined)}
          />
        ) : (
          buttons
        )}
      </div>
      {narrow && expanded ? <div className="flex flex-row">{buttons}</div> : null}
    </div>
  );
}
