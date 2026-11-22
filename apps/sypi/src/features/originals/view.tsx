import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { OriginalsConfig } from "../../config/domains/originals.ts";
import type { CaptureNote } from "../../runtime/originals.ts";
import { maskForDisplay } from "../../redaction.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import {
  HeaderRows,
  PageButton,
  PageShell,
  SHELL_ROWS,
  headerRows,
  wrapRows,
  type HeaderLine,
  type PageKey,
} from "../page-shell.tsx";
import { fill } from "../session-commands/model.ts";
import type { OriginalMessage, Originals } from "./model.ts";

const captureText = (ui: OriginalsConfig, note: CaptureNote): string =>
  note.limitBytes === undefined
    ? ui.captureInterrupted
    : fill(ui.captureLimit, { limit: note.limitBytes });

function messageText(
  ui: OriginalsConfig,
  message: OriginalMessage,
  window: { start: number; end: number; total: number } | undefined,
): string {
  const words: Record<OriginalMessage, string> = {
    idle: "",
    loading: ui.reading,
    stored: ui.stored,
    storedPartial: ui.storedPartial,
    window:
      window === undefined
        ? ui.storedPartial
        : fill(ui.window, { start: window.start, end: window.end, total: window.total }),
    expired: ui.expired,
    unavailable: ui.unavailable,
    failed: ui.failed,
    unsupported: ui.unsupported,
    pinned: ui.pinned,
    unpinned: ui.unpinned,
    pinExpired: ui.pinExpired,
    retentionSaved: ui.retentionSaved,
    retentionConflict: ui.retentionConflict,
    retentionInvalid: ui.retentionInvalid,
  };
  return words[message];
}

/** The stored original of one tool output: its bytes by window, pin and retention days. */
export function OriginalsView({ page }: { readonly page: Originals }): ReactElement {
  const { config } = useEnvironment();
  const ui = config.originals;
  const { rows, columns } = useRenderContext().viewport;
  const state = useStore(page.state, (s) => s);
  const editing = state.draft !== undefined;
  const width = Math.max(1, columns - 4);
  const window = state.window;
  const top = headerRows(
    [
      { text: ui.scope, tone: "text-subtle" },
      { text: messageText(ui, state.message, window), tone: "text-ink" },
      ...(state.split ? [{ text: ui.splitNote, tone: "text-warning" }] : []),
      ...(state.capture === undefined
        ? []
        : [{ text: captureText(ui, state.capture), tone: "text-warning" }]),
      ...(state.retention === undefined
        ? []
        : [{ text: fill(ui.retention, { days: state.retention.days }), tone: "text-subtle" }]),
    ] satisfies HeaderLine[],
    width,
  );
  const labels = [
    ...(state.pinned === undefined ? [] : [state.pinned ? ui.unpinLabel : ui.pinLabel]),
    ...(window === undefined ? [] : [ui.previous, ui.next]),
  ];
  const buttonRows =
    labels.length === 0
      ? 0
      : Math.ceil(
          (labels.reduce((sum, label) => sum + label.length, 0) + 2 * labels.length) / width,
        );
  const titleRows = wrapRows(`${ui.title} ${ui.close}`, columns - 2).length;
  const hints = editing ? ui.hintsRetention : ui.hints;
  const hintRows = wrapRows(hints, columns - 2).length;
  const fit = Math.max(1, rows - SHELL_ROWS - titleRows - hintRows - top.length - buttonRows);
  const lines = wrapRows(maskForDisplay(state.text, config), width);
  const max = Math.max(0, lines.length - fit);
  const first = Math.min(state.scroll, max);
  const onKey = (event: PageKey): boolean => {
    const plain = event.modifiers.length === 0;
    const is = (chord: string): boolean => chord !== "" && matchesChord(event, chord);
    if (editing) {
      if (plain && event.key === "Enter") void page.saveRetention();
      else if (plain && event.key === "Escape") page.cancelRetention();
      else return false;
      return true;
    }
    if (plain && event.key === "Escape") page.close();
    else if (is(ui.keyPrevious)) void page.move(-1);
    else if (is(ui.keyNext)) void page.move(1);
    else if (is(ui.keyPin)) void page.togglePin();
    else if (is(ui.keyRetention)) page.startRetention();
    else if (plain && event.key === "ArrowDown") page.scroll(1, max);
    else if (plain && event.key === "ArrowUp") page.scroll(-1, max);
    else if (plain && event.key === "PageDown") page.scroll(fit, max);
    else if (plain && event.key === "PageUp") page.scroll(-fit, max);
    else return false;
    return true;
  };
  return (
    <PageShell
      title={ui.title}
      hints={hints}
      onKey={onKey}
      {...(editing
        ? {
            field: { value: state.draft ?? "", onChange: (draft) => page.setDraft(draft) },
            prompt: ui.retentionPrompt,
          }
        : {})}
      close={{ label: ui.close, run: () => page.close() }}
    >
      <HeaderRows rows={top} />
      <div className="flex flex-row gap-2 px-2">
        {state.pinned !== undefined && (
          <PageButton className="text-accent" onClick={() => void page.togglePin()}>
            {state.pinned ? ui.unpinLabel : ui.pinLabel}
          </PageButton>
        )}
        {window !== undefined && (
          <>
            <PageButton
              className={window.start === 0 ? "text-subtle" : "text-accent"}
              onClick={() => void page.move(-1)}
            >
              {ui.previous}
            </PageButton>
            <PageButton
              className={window.end >= window.total ? "text-subtle" : "text-accent"}
              onClick={() => void page.move(1)}
            >
              {ui.next}
            </PageButton>
          </>
        )}
      </div>
      <div className="flex flex-col flex-1 min-h-0">
        {lines.slice(first, first + fit).map((line, at) => (
          <span key={`${first + at}`} className="px-2 text-ink">
            {line}
          </span>
        ))}
      </div>
    </PageShell>
  );
}
