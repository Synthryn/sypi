import type { ReactElement } from "react";
import type { SavedResetsConfig } from "../../config/domains/saved-resets.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Card, List, ListItem, Loading, SectionHeader } from "../../ui/index.ts";
import {
  choicesOf,
  confirmText,
  windowText,
  type AccountRow,
  type ResetsModel,
  type ResetsState,
} from "./resets-model.ts";

/** The key hints of the usage page while a reset is being chosen or confirmed. */
export const resetHints = (ui: SavedResetsConfig, mode: ResetsState["mode"]): string | undefined =>
  mode === "pick" ? ui.pickHints : mode === "confirm" ? ui.confirmHints : undefined;

function RowLines({
  row,
  ui,
  ascii,
}: {
  readonly row: AccountRow;
  readonly ui: SavedResetsConfig;
  readonly ascii: boolean;
}): ReactElement {
  if (row.resets === undefined)
    return (
      <span className="text-warning break-words">
        {fill(ui.error, { account: row.account.label, error: row.error ?? "" })}
      </span>
    );
  return (
    <>
      <span className="text-ink">
        {fill(ui.available, { account: row.account.label, count: row.resets.available })}
      </span>
      {row.resets.credits.map((credit) => {
        const line = fill(ui.credit, {
          title: credit.title ?? credit.id,
          window: windowText(ui, credit.window),
          expires: credit.expiresAt ?? ui.never,
        });
        return (
          <span key={credit.id} className="pl-2 text-subtle break-words">
            {ascii ? line.replaceAll("\u00b7", "-") : line}
          </span>
        );
      })}
    </>
  );
}

/** Per-account saved resets, the picker for `/usage reset` and its confirmation. */
export function ResetsSection({ model }: { readonly model: ResetsModel }): ReactElement {
  const { config } = useEnvironment();
  const ui = config.savedResets;
  const ascii = config.appearance.ascii;
  const state = useStore(model.state, (s) => s);
  const choices = choicesOf(state.rows);
  const chosen = state.confirming;
  return (
    <Card compact>
      <SectionHeader title={ui.heading} />
      {state.status === "loading" && <Loading label={config.usage.loading} />}
      {state.rows.map((row) => (
        <RowLines key={row.account.accountId} row={row} ui={ui} ascii={ascii} />
      ))}
      {state.mode === "pick" && (
        <List label={ui.heading}>
          {choices.map((choice, at) => (
            <ListItem
              key={`${choice.row.account.accountId}:${choice.credit.id}`}
              selected={at === state.selected}
              title={fill(ui.pickLine, {
                account: choice.row.account.label,
                title: choice.credit.title ?? choice.credit.id,
                window: windowText(ui, choice.credit.window),
              })}
            />
          ))}
        </List>
      )}
      {state.mode === "confirm" && chosen !== undefined && (
        <span className="text-danger break-words">{confirmText(ui, chosen)}</span>
      )}
      {state.mode === "spending" && <Loading label={config.usage.loading} />}
      {state.message !== undefined && <span className="text-ink break-words">{state.message}</span>}
    </Card>
  );
}
