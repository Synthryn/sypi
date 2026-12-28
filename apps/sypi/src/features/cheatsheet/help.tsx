import { hintKey } from "../../actions/hint-keys.ts";
import { useState, type ReactElement } from "react";
import type { ActionRegistry } from "../../actions/registry.ts";
import { buildCatalog } from "../../actions/catalog.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { SearchSheet } from "../../ui/search-sheet.tsx";
import { List } from "../../ui/list-item.tsx";
import { ListRow } from "../../ui/list.tsx";
import { formatChord } from "../../ui/shortcut.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { rank } from "../palette/scopes.ts";
import type { Feature } from "../feature.ts";
import { AREAS, areaOfAction } from "./model.ts";

const OWNER = "help";
const HELP_OPEN = "help.open";

interface Row {
  readonly label: string;
  readonly note: string;
  readonly sub?: string;
}

function Block({
  title,
  rows,
}: {
  readonly title: string;
  readonly rows: readonly Row[];
}): ReactElement | null {
  const { theme } = useEnvironment();
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col">
      <span className={theme.typography.footnote}>{title}</span>
      <List>
        {rows.map((row) => (
          <ListRow
            key={`${row.label}${row.note}`}
            plain="inset"
            title={row.label}
            {...(row.sub === undefined ? {} : { subtitle: row.sub })}
            shortcut={row.note}
          />
        ))}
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
    { label: sheet.helpMessage, note: "Enter" },
    { label: sheet.helpCommands, note: prefix },
    { label: sheet.helpAttach, note: "@" },
    { label: sheet.helpPalette, note: chord("palette.open") },
    { label: sheet.helpKeys, note: chord("cheatsheet.open") },
  ];
  const learn: Row[] = ["grants.open", "extensions.open"].flatMap((id) => {
    const action = all.find((candidate) => candidate.id === id);
    return action === undefined
      ? []
      : [
          {
            label: action.title,
            note: "",
            sub: action.slash.map((s) => `${prefix}${s}`).join(" "),
          },
        ];
  });
  const aliased = all.filter((action) => !action.hidden && action.slash.length > 1);
  // Aliases under the same area names as Hotkeys, not as one long run.
  const names = AREAS.map((area) => ({
    area,
    rows: aliased
      .filter((action) => areaOfAction(action) === area)
      .map((action) => ({
        label: `${prefix}${action.slash[0]}`,
        note: action.slash
          .slice(1)
          .map((s) => `${prefix}${s}`)
          .join(" "),
      })),
  }));
  const keep = (rows: readonly Row[]): readonly Row[] =>
    rank(
      rows.map((row) => ({ ...row, keywords: `${row.note} ${row.sub ?? ""}` })),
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
      <div className="flex flex-col gap-1">
        <Block title={sheet.helpStart} rows={keep(start)} />
        <Block title={sheet.helpLearn} rows={keep(learn)} />
        {names.map(({ area, rows }) => (
          <Block key={area} title={`${sheet.helpAliases}: ${sheet[area]}`} rows={keep(rows)} />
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
