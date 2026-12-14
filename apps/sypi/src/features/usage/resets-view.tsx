import type { ReactElement } from "react";
import type { SavedResetsConfig } from "../../config/domains/saved-resets.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Card, SectionHeader } from "../../ui/surfaces.tsx";
import {
  choicesOf,
  confirmText,
  type AccountRow,
  type ResetsModel,
  type ResetsState,
} from "./resets-model.ts";

/** The key hints of the usage page while a reset is being chosen or confirmed. */
export const resetHints = (ui: SavedResetsConfig, mode: ResetsState["mode"]): string | undefined =>
  mode === "pick" ? ui.pickHints : mode === "confirm" ? ui.confirmHints : undefined;

function RowLines({ row, ui }: { readonly row: AccountRow; readonly ui: SavedResetsConfig }) {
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
      {row.resets.credits.map((credit) => (
        <span key={credit.id} className="pl-2 text-subtle break-words">
          {fill(ui.credit, {
            title: credit.title ?? credit.id,
            window: credit.window ?? ui.anyWindow,
            expires: credit.expiresAt ?? ui.never,
          })}
        </span>
      ))}
    </>
  );
}

/** Per-account saved resets, the picker for `/usage reset` and its confirmation. */
export function ResetsSection({ model }: { readonly model: ResetsModel }): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.savedResets;
  const state = useStore(model.state, (s) => s);
  const choices = choicesOf(state.rows);
  const chosen = state.confirming;
  return (
    <Card>
      <SectionHeader title={ui.heading} />
      {state.status === "loading" && <span className="text-subtle">{config.usage.loading}</span>}
      {state.rows.map((row) => (
        <RowLines key={row.account.accountId} row={row} ui={ui} />
      ))}
      {state.mode === "pick" && (
        <>
          {choices.map((choice, at) => (
            <span
              key={`${choice.row.account.accountId}:${choice.credit.id}`}
              className={`break-words ${at === state.selected ? `${theme.typography.strong} text-accent` : "text-ink"}`}
            >
              {`${at === state.selected ? theme.icons.prompt : " "} ${fill(ui.pickLine, {
                account: choice.row.account.label,
                provider: choice.row.resets.provider,
                title: choice.credit.title ?? choice.credit.id,
                window: choice.credit.window ?? ui.anyWindow,
              })}`}
            </span>
          ))}
        </>
      )}
      {state.mode === "confirm" && chosen !== undefined && (
        <span className="text-danger break-words">{confirmText(ui, chosen)}</span>
      )}
      {state.mode === "spending" && <span className="text-subtle">{config.usage.loading}</span>}
      {state.message !== undefined && <span className="text-ink break-words">{state.message}</span>}
    </Card>
  );
}
