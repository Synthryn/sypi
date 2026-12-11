import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { PRESSED, PRESSED_ON_CARD } from "../../ui/surfaces.tsx";
import type { ReceiptsConfig } from "../../config/domains/receipts.ts";
import type { SavedRequest } from "../../runtime/saved-requests.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import { PageShell, type PageKey } from "../page-shell.tsx";
import type { SavedRequests, SavedState } from "./saved-model.ts";
import { allowanceLine, callLines } from "./saved-text.ts";
import { fill } from "../../text/template.ts";

/** Rows around the list: the title row, scope note, status and hints. */
const CHROME_ROWS = 5;

const stateText = (ui: ReceiptsConfig, state: SavedRequest["state"]): string =>
  ({
    pending: ui.statePending,
    "outcome-unknown": ui.stateUnknown,
    completed: ui.stateCompleted,
    terminal: ui.stateTerminal,
  })[state];

function List({ page, state }: { readonly page: SavedRequests; readonly state: SavedState }) {
  const { config, theme } = useEnvironment();
  const ui = config.receipts;
  const { rows } = useRenderContext().viewport;
  const fit = Math.max(1, rows - CHROME_ROWS);
  const first = Math.min(
    Math.max(0, state.selected - fit + 1),
    Math.max(0, state.requests.length - fit),
  );
  const note =
    state.list === "idle"
      ? ui.idle
      : state.list === "loading"
        ? ui.loading
        : state.list === "unsupported"
          ? ui.unsupported
          : state.list === "failed"
            ? ui.unavailable
            : state.requests.length === 0
              ? ui.noRequests
              : undefined;
  return (
    <>
      {note !== undefined && <span className="px-2 text-subtle">{note}</span>}
      {state.requests.slice(first, first + fit).map((request, at) => {
        const index = first + at;
        const selected = index === state.selected;
        return (
          <div
            key={request.submissionId}
            data-testid={`usage-request-${request.submissionId}`}
            className={`flex flex-row gap-2 px-2 ${selected ? `bg-raised ${PRESSED_ON_CARD}` : PRESSED}`}
            onClick={() => {
              page.select(index - state.selected);
              void page.openReceipt();
            }}
          >
            <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
            <span
              className={`flex-1 min-w-0 truncate ${selected ? `${theme.typography.strong} text-accent` : "text-ink"}`}
            >
              {fill(ui.requestLine, {
                n: index + 1,
                id: request.submissionId,
                state: stateText(ui, request.state),
              })}
            </span>
          </div>
        );
      })}
      {state.cursor !== undefined && (
        <span className="px-2 text-subtle">{fill(ui.more, { count: state.requests.length })}</span>
      )}
    </>
  );
}

function Receipt({ state, now }: { readonly state: SavedState; readonly now: number }) {
  const { config } = useEnvironment();
  const ui = config.receipts;
  const receipt = state.receiptData;
  const id = state.requests[state.selected]?.submissionId ?? "";
  return (
    <>
      <span className="px-2 text-accent truncate">{fill(ui.receiptHeading, { id })}</span>
      <span className="px-2 text-subtle">{ui.scope}</span>
      {state.receipt === "loading" && <span className="px-2 text-subtle">{ui.receiptReading}</span>}
      {state.receipt === "failed" && <span className="px-2 text-warning">{ui.receiptFailed}</span>}
      {state.receipt === "mismatch" && <span className="px-2 text-warning">{ui.mismatch}</span>}
      {receipt !== undefined && (
        <>
          <span className="px-2 text-subtle">
            {fill(ui.receiptStatus, { status: receipt.status })}
          </span>
          {callLines(ui, receipt, state.call).map((line, at) => (
            <span key={`${at}:${line}`} className="px-2 text-ink break-words">
              {line}
            </span>
          ))}
        </>
      )}
      {state.allowance !== undefined && (
        <span className="px-2 text-subtle break-words">
          {allowanceLine(ui, state.allowance, state.allowanceFailed, now)}
        </span>
      )}
    </>
  );
}

function Contributors({ state }: { readonly state: SavedState }) {
  const { config } = useEnvironment();
  const ui = config.receipts;
  const data = state.contributorData;
  const request = data?.requests[state.contributorRequest];
  const entry = request?.contributors[state.contributorAt];
  const note =
    state.contributors === "loading"
      ? ui.contributorsReading
      : state.contributors === "unsupported"
        ? ui.contributorsUnsupported
        : state.contributors === "failed"
          ? ui.contributorsFailed
          : state.contributors === "mismatch"
            ? ui.contributorsMismatch
            : undefined;
  return (
    <>
      <span className="px-2 text-subtle">{ui.contributorsNote}</span>
      {note !== undefined && <span className="px-2 text-warning">{note}</span>}
      {data !== undefined && (
        <>
          <span className="px-2 text-ink">
            {fill(ui.contributorsStatus, { status: data.status })}
          </span>
          {data.requests.length === 0 && (
            <span className="px-2 text-subtle">{ui.contributorsNone}</span>
          )}
        </>
      )}
      {request !== undefined && data !== undefined && (
        <>
          <span className="px-2 text-ink break-words">
            {fill(ui.contributorRequest, {
              n: state.contributorRequest + 1,
              total: data.requests.length,
              effect: request.effectId,
              status: request.status,
              at: request.contributors.length === 0 ? 0 : state.contributorAt + 1,
              count: request.contributors.length,
            })}
          </span>
          <span className="px-2 text-ink break-words">
            {entry === undefined
              ? ui.contributorEmpty
              : fill(ui.contributorLine, {
                  kind: entry.kind,
                  format: entry.format,
                  source: entry.sourceId,
                  checksum: entry.checksum,
                })}
          </span>
        </>
      )}
    </>
  );
}

/** Saved requests, one request's provider receipts, and its redacted contributors. */
export function SavedView({
  page,
  now,
}: {
  readonly page: SavedRequests;
  readonly now: () => number;
}): ReactElement {
  const { config } = useEnvironment();
  const ui = config.receipts;
  const state = useStore(page.state, (s) => s);
  const onKey = (event: PageKey): boolean => {
    const is = (chord: string): boolean => chord !== "" && matchesChord(event, chord);
    if (event.modifiers.length === 0 && event.key === "Escape") page.back();
    else if (state.level === "list" && is(ui.keyRefresh)) void page.refresh();
    else if (state.level === "list" && is(ui.keyMore)) void page.more();
    else if (state.level === "list" && is(ui.keyUp)) page.select(-1);
    else if (state.level === "list" && is(ui.keyDown)) page.select(1);
    else if (state.level === "list" && event.key === "Enter") void page.openReceipt();
    else if (state.level === "receipt" && is(ui.keyRefresh)) void page.readReceipt();
    else if (state.level === "receipt" && is(ui.keyInspect)) void page.inspect();
    else if (state.level !== "list" && is(ui.keyPrevious)) page.step(-1);
    else if (state.level !== "list" && is(ui.keyNext)) page.step(1);
    else if (state.level === "contributors" && is(ui.keyUp)) page.contributor(-1);
    else if (state.level === "contributors" && is(ui.keyDown)) page.contributor(1);
    else if (state.level === "contributors" && is(ui.keyFirst)) page.contributor(0, true);
    else if (state.level === "contributors" && is(ui.keyLast)) page.contributor(Infinity, true);
    else return false;
    return true;
  };
  const hints = {
    list: ui.hintsList,
    receipt: ui.hintsReceipt,
    contributors: ui.hintsContributors,
  };
  return (
    <PageShell
      title={ui.title}
      hints={hints[state.level]}
      onKey={onKey}
      close={{ label: ui.close, run: () => page.back() }}
    >
      {state.level === "list" && (
        <>
          <span className="px-2 text-subtle">{ui.scope}</span>
          <List page={page} state={state} />
        </>
      )}
      {state.level === "receipt" && <Receipt state={state} now={now()} />}
      {state.level === "contributors" && <Contributors state={state} />}
    </PageShell>
  );
}
