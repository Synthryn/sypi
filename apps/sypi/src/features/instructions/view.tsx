import type { ReactElement } from "react";
import { keyHints } from "../hint-keys.ts";
import { useRenderContext } from "@synthryn/sytui";
import type { InstructionsConfig } from "../../config/domains/instructions.ts";
import { maskForDisplay } from "../../redaction.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import {
  HeaderRows,
  PageShell,
  SHELL_ROWS,
  headerRows,
  wrapRows,
  type HeaderLine,
  type PageKey,
} from "../page-shell.tsx";
import { unreadSources, type Instructions, type InstructionsState } from "./model.ts";
import { fill } from "../../text/template.ts";
import type { RuleFiles } from "../../../../../packages/runtime/src/context/rule-files.ts";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import { LongText } from "../../ui/long-text-view.tsx";
import { ConfirmDialog } from "../confirm-dialog.tsx";

const noteOf = (ui: InstructionsConfig, read: InstructionsState["read"]): string | undefined =>
  ({
    loading: ui.reading,
    unsupported: ui.unsupported,
    unavailable: ui.unavailable,
    refused: ui.refused,
    ready: undefined,
  })[read];

function header(ui: InstructionsConfig, state: InstructionsState): HeaderLine[] {
  const preview = state.preview;
  const note = noteOf(ui, state.read);
  return [
    { text: ui.scope, tone: "text-subtle" },
    ...(note === undefined ? [] : [{ text: note, tone: "text-subtle" }]),
    ...(preview === undefined
      ? []
      : [
          {
            text: fill(ui.revision, {
              revision: preview.settingsRevision,
              skills: preview.skillCount,
            }),
            tone: "text-subtle",
          },
          { text: ui.status, tone: "text-subtle" },
          ...(unreadSources(preview).length === 0
            ? []
            : [
                {
                  text: fill(keyHints(ui.unreadLine, ui), {
                    sources: unreadSources(preview).join(", "),
                  }),
                  tone: "text-primary",
                },
              ]),
          ...(state.problem === undefined ? [] : [{ text: state.problem, tone: "text-primary" }]),
          ...(!ui.showSources
            ? []
            : [
                { text: ui.sourcesHeading, tone: "text-primary" },
                ...preview.sources.map((source) => ({
                  text: fill(ui.sourceLine, { kind: source.kind, id: source.id }),
                  tone: "text-ink",
                })),
                {
                  text:
                    preview.revisions.length === 0 ? ui.revisionsUnavailable : ui.revisionsHeading,
                  tone: "text-primary",
                },
                ...preview.revisions.map((revision) => ({
                  text: fill(ui.revisionLine, {
                    profile: revision.profileId,
                    status: revision.status,
                    revision: revision.revision ?? "",
                  }),
                  tone: "text-ink",
                })),
              ]),
        ]),
  ];
}

export function InstructionsView({ page }: { readonly page: Instructions }): ReactElement {
  const { config } = useEnvironment();
  const ui = config.instructions;
  const { rows, columns } = useRenderContext().viewport;
  const state = useStore(page.state, (s) => s);
  const width = Math.max(1, columns - 4);
  const top = headerRows(header(ui, state), width);
  const titleRows = wrapRows(`${ui.title} ${ui.close}`, columns - 2).length;
  const hints = keyHints(ui.hints, ui);
  const hintRows = wrapRows(hints, columns - 2).length;
  const fit = Math.max(1, rows - SHELL_ROWS - titleRows - hintRows - top.length);
  const lines = wrapRows(maskForDisplay(state.preview?.text ?? "", config), width);
  const max = Math.max(0, lines.length - fit);
  const first = Math.min(state.scroll, max);
  const onKey = (event: PageKey): boolean => {
    const is = (chord: string): boolean => chord !== "" && matchesChord(event, chord);
    if (event.modifiers.length === 0 && event.key === "Escape") page.close();
    else if (is(ui.keyRefresh)) void page.refresh();
    else if (is(ui.keyUseUnread)) void page.askUnread();
    else if (is(ui.keyDown)) page.scroll(1, max);
    else if (is(ui.keyUp)) page.scroll(-1, max);
    else if (is(ui.keyPageDown)) page.scroll(fit, max);
    else if (is(ui.keyPageUp)) page.scroll(-fit, max);
    else return false;
    return true;
  };
  return (
    <PageShell
      title={ui.title}
      hints={hints}
      onKey={onKey}
      close={{ label: ui.close, run: () => page.close() }}
    >
      <HeaderRows rows={top} />
      <div className="flex flex-col flex-1 min-h-0">
        {lines.slice(first, first + fit).map((line, at) => (
          <span key={`${first + at}`} className="px-2 text-ink">
            {line}
          </span>
        ))}
      </div>
      {state.asking !== undefined && <TurnOnDialog page={page} files={state.asking.files} />}
    </PageShell>
  );
}

/** What the agent would be told from now on, before the files that say it are turned on. */
function TurnOnDialog({
  page,
  files,
}: {
  readonly page: Instructions;
  readonly files: RuleFiles;
}): ReactElement {
  const { config } = useEnvironment();
  const ui = config.instructions;
  const listed = files.sources.map(({ kind, id }) => showForApproval(`${kind}: ${id}`)).join("\n");
  const said = showForApproval(maskForDisplay(files.text, config), "\n\t");
  const text = [ui.askNote, listed, said].filter((part) => part !== "").join("\n\n");
  return (
    <ConfirmDialog
      title={ui.askTitle}
      message={<LongText className="text-ink break-words" text={text} />}
      confirm={ui.askYes}
      cancel={ui.askNo}
      grants={text}
      width={90}
      testId="instructions-turn-on"
      onConfirm={() => void page.turnOn()}
      onClose={() => page.cancel()}
    />
  );
}
