import { hintKey } from "../../actions/hint-keys.ts";
import { useState, type ReactElement } from "react";
import type { ActionRegistry } from "../../actions/registry.ts";
import { buildCatalog } from "../../actions/catalog.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { cells } from "../../text/graphemes.ts";
import { SearchSheet } from "../../ui/search-sheet.tsx";
import { List, ListHeading } from "../../ui/list-item.tsx";
import { ListRow } from "../../ui/list.tsx";
import { gapY } from "../../ui/space.ts";
import { formatChord } from "../../actions/chord-text.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { rank } from "../palette/scopes.ts";
import type { Feature } from "../feature.ts";
import { AREAS, areaOfAction } from "./model.ts";

const OWNER = "help";
const HELP_OPEN = "help.open";

interface Row {
  readonly label: string;
  /** The key that does it. */
  readonly key?: string;
  readonly sub?: string;
  /** The command's other names, in a column beside it. */
  readonly aliases?: string;
}

/** `column`: the cells the alias rows give the command's own name, so the other names line up. */
function Block({
  title,
  rows,
  column,
}: {
  readonly title: string;
  readonly rows: readonly Row[];
  readonly column: number;
}): ReactElement | null {
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col">
      <ListHeading flush>{title}</ListHeading>
      <List>
        {rows.map((row) =>
          row.aliases === undefined ? (
            <ListRow
              key={row.label}
              title={row.label}
              {...(row.sub === undefined ? {} : { subtitle: row.sub })}
              {...(row.key === undefined ? {} : { shortcut: row.key })}
            />
          ) : (
            <ListRow key={row.label} testId={`help-alias-${row.label.slice(1)}`}>
              {/* Boxes, not text runs: linear mode reads two runs as one word. */}
              <div className="shrink-0 text-ink" style={{ width: `${column}ch` }}>
                {row.label}
              </div>
              <div className="flex-1 min-w-0 truncate text-subtle">{row.aliases}</div>
            </ListRow>
          ),
        )}
      </List>
    </div>
  );
}

/** The help dialog: first steps, topic commands and the other names a command answers to, from the live actions. */
function HelpView({
  actions,
  onClose,
}: {
  readonly actions: ActionRegistry;
  readonly onClose: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const sheet = config.cheatsheet;
  const prefix = config.composer.slashPrefix;
  const [query, setQuery] = useState("");
  const all = buildCatalog(actions.list(), config.actions).actions;
  const chord = (id: string): string => {
    const first = hintKey(all.find((action) => action.id === id)?.keys ?? []);
    return first === undefined ? "" : formatChord(first);
  };
  const start: Row[] = [
    { label: sheet.helpMessage, key: "Enter" },
    { label: sheet.helpCommands, key: prefix },
    { label: sheet.helpAttach, key: "@" },
    { label: sheet.helpPalette, key: chord("palette.open") },
    { label: sheet.helpKeys, key: chord("cheatsheet.open") },
  ];
  const learn: Row[] = ["grants.open", "extensions.open"].flatMap((id) => {
    const action = all.find((candidate) => candidate.id === id);
    return action === undefined
      ? []
      : [{ label: action.title, sub: action.slash.map((s) => `${prefix}${s}`).join(" ") }];
  });
  const aliased = all.filter((action) => !action.hidden && action.slash.length > 1);
  // Aliases under the same area names as Hotkeys, not as one long run.
  const names = AREAS.map((area) => ({
    area,
    rows: aliased
      .filter((action) => areaOfAction(action) === area)
      .map((action) => ({
        label: `${prefix}${action.slash[0]}`,
        aliases: action.slash
          .slice(1)
          .map((s) => `${prefix}${s}`)
          .join(" "),
      })),
  }));
  // Measured over every name, so typing does not move the column.
  const column = Math.max(0, ...aliased.map((action) => cells(`${prefix}${action.slash[0]}`))) + 2;
  const keep = (rows: readonly Row[]): readonly Row[] =>
    rank(
      rows.map((row) => ({
        ...row,
        keywords: `${row.key ?? ""} ${row.aliases ?? ""} ${row.sub ?? ""}`,
      })),
      query,
    );
  return (
    <SearchSheet
      label={sheet.helpTitle}
      title={sheet.helpTitle}
      onClose={onClose}
      width={64}
      search={{
        label: sheet.helpTitle,
        placeholder: sheet.helpPlaceholder,
        value: query,
        onChange: setQuery,
      }}
    >
      <div className={`flex flex-col ${gapY(1)}`}>
        <Block title={sheet.helpStart} rows={keep(start)} column={column} />
        <Block title={sheet.helpLearn} rows={keep(learn)} column={column} />
        {names.map(({ area, rows }) => (
          <Block
            key={area}
            title={`${sheet.helpAliases}: ${sheet[area]}`}
            rows={keep(rows)}
            column={column}
          />
        ))}
      </div>
    </SearchSheet>
  );
}

function Sheet({
  open,
  actions,
}: {
  readonly open: Store<boolean>;
  readonly actions: ActionRegistry;
}): ReactElement | null {
  const isOpen = useStore(open, (value) => value);
  return isOpen ? <HelpView actions={actions} onClose={() => open.set(false)} /> : null;
}

/** `/help`: where to start, the topic commands and the alternative names of commands. */
export const helpFeature: Feature = {
  id: OWNER,
  install({ slots, actions }) {
    const open = createStore(false);
    const registration = slots.register({
      slot: "palette",
      owner: OWNER,
      op: { kind: "add" },
      render: () => <Sheet open={open} actions={actions} />,
    });
    const undo = actions.provide({ id: HELP_OPEN, run: () => open.set(true) });
    return () => {
      undo();
      if (registration.ok) registration.registration.dispose();
      open.set(false);
    };
  },
};
