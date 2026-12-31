import { useContext, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { keyHints } from "../hint-keys.ts";
import type { ReceiptsConfig } from "../../config/domains/receipts.ts";
import type { SavedRequest } from "../../runtime/saved-requests.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  List,
  ListRow,
  Loading,
  Notice,
  Refocus,
  Skeleton,
  gapY,
  px,
  type Tone,
} from "../../ui/index.ts";
import { matchesChord } from "../composer/model.ts";
import { PageShell, type PageKey } from "../page-shell.tsx";
import type { SavedRequests, SavedState } from "./saved-model.ts";
import { allowanceLine, callLines } from "./saved-text.ts";

/** Rows around the list: the title row, scope note, status and hints. */
const CHROME_ROWS = 5;

const stateText = (ui: ReceiptsConfig, state: SavedRequest["state"]): string =>
  ({
    pending: ui.statePending,
    "outcome-unknown": ui.stateUnknown,
    completed: ui.stateCompleted,
    terminal: ui.stateTerminal,
  })[state];

const stateTone = (state: SavedRequest["state"]): Tone =>
  (
    {
      pending: "warning",
      "outcome-unknown": "danger",
      completed: "success",
      terminal: "muted",
    } as const
  )[state];

const asciiLine = (text: string, ascii: boolean): string =>
  ascii ? text.replaceAll("\u00b7", "-") : text;

function RequestList({
  page,
  state,
}: {
  readonly page: SavedRequests;
  readonly state: SavedState;
}): ReactElement {
  const { config } = useEnvironment();
  const refocus = useContext(Refocus);
  const ui = config.receipts;
  const { rows } = useRenderContext().viewport;
  const fit = Math.max(1, rows - CHROME_ROWS);
  const first = Math.min(
    Math.max(0, state.selected - fit + 1),
    Math.max(0, state.requests.length - fit),
  );

  if (state.list === "loading" && state.requests.length === 0) {
    return (
      <div className={px(2)}>
        <Loading label={ui.loading} />
        <Skeleton rows={3} />
      </div>
    );
  }
  if (state.list === "unsupported" || state.list === "failed") {
    return (
      <ErrorState
        title={state.list === "unsupported" ? ui.unsupported : ui.unavailable}
        {...(state.list === "failed"
          ? {
              onRetry: () => {
                void page.refresh();
                refocus();
              },
            }
          : {})}
      />
    );
  }
  if (state.list === "idle") {
    return (
      <EmptyState
        icon="clock"
        title={ui.idle}
        actionLabel="Refresh"
        onAction={() => {
          void page.refresh();
          refocus();
        }}
      />
    );
  }
  if (state.requests.length === 0) {
    return <EmptyState icon="clock" title={ui.noRequests} />;
  }

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <List label={ui.title}>
        {state.requests.slice(first, first + fit).map((request, at) => {
          const index = first + at;
          const selected = index === state.selected;
          return (
            <ListRow
              plain="flush"
              key={request.submissionId}
              testId={`usage-request-${request.submissionId}`}
              selected={selected}
              title={fill(ui.requestLine, {
                n: index + 1,
                id: request.submissionId,
                state: stateText(ui, request.state),
              })}
              accessory={
                <Badge tone={stateTone(request.state)}>{stateText(ui, request.state)}</Badge>
              }
              onPress={() => {
                page.select(index - state.selected);
                void page.openReceipt();
                refocus();
              }}
            />
          );
        })}
      </List>
      {state.cursor !== undefined && (
        <span className="px-2 text-subtle">{fill(ui.more, { count: state.requests.length })}</span>
      )}
    </div>
  );
}

function Receipt({
  page,
  state,
  now,
}: {
  readonly page: SavedRequests;
  readonly state: SavedState;
  readonly now: number;
}): ReactElement {
  const { config } = useEnvironment();
  const refocus = useContext(Refocus);
  const ui = config.receipts;
  const ascii = config.appearance.ascii;
  const receipt = state.receiptData;
  const id = state.requests[state.selected]?.submissionId ?? "";
  const errorText =
    state.receipt === "mismatch"
      ? ui.mismatch
      : state.receipt === "failed"
        ? ui.receiptFailed
        : undefined;
  return (
    <div className={`flex flex-col ${gapY(1)} ${px(2)}`}>
      <span className="text-primary truncate">{fill(ui.receiptHeading, { id })}</span>
      <span className="text-subtle">{ui.scope}</span>
      {state.receipt === "loading" && <Loading label={ui.receiptReading} />}
      {errorText !== undefined && receipt === undefined && (
        <ErrorState
          title={errorText}
          onRetry={() => {
            void page.readReceipt();
            refocus();
          }}
        />
      )}
      {errorText !== undefined && receipt !== undefined && (
        <Notice tone="warning">{errorText}</Notice>
      )}
      {receipt !== undefined && (
        <Card compact className={gapY(0)}>
          <span className="text-subtle">{fill(ui.receiptStatus, { status: receipt.status })}</span>
          {callLines(ui, receipt, state.call).map((line, at) => (
            <span key={`${at}:${line}`} className="text-ink break-words">
              {asciiLine(line, ascii)}
            </span>
          ))}
        </Card>
      )}
      {state.allowance !== undefined && (
        <span className="text-subtle break-words">
          {asciiLine(allowanceLine(ui, state.allowance, state.allowanceFailed, now), ascii)}
        </span>
      )}
    </div>
  );
}

function Contributors({ state }: { readonly state: SavedState }): ReactElement {
  const { config } = useEnvironment();
  const ui = config.receipts;
  const data = state.contributorData;
  const request = data?.requests[state.contributorRequest];
  const entry = request?.contributors[state.contributorAt];
  const errorNote =
    state.contributors === "unsupported"
      ? ui.contributorsUnsupported
      : state.contributors === "failed"
        ? ui.contributorsFailed
        : state.contributors === "mismatch"
          ? ui.contributorsMismatch
          : undefined;
  return (
    <div className={`flex flex-col ${gapY(1)} ${px(2)}`}>
      <span className="text-subtle">{ui.contributorsNote}</span>
      {state.contributors === "loading" && <Loading label={ui.contributorsReading} />}
      {errorNote !== undefined && <ErrorState title={errorNote} />}
      {data !== undefined && (
        <>
          <span className="text-ink">{fill(ui.contributorsStatus, { status: data.status })}</span>
          {data.requests.length === 0 && <EmptyState icon="info" title={ui.contributorsNone} />}
        </>
      )}
      {request !== undefined && data !== undefined && (
        <Card compact className={gapY(0)}>
          <span className="text-ink break-words">
            {fill(ui.contributorRequest, {
              n: state.contributorRequest + 1,
              total: data.requests.length,
              effect: request.effectId,
              status: request.status,
              at: request.contributors.length === 0 ? 0 : state.contributorAt + 1,
              count: request.contributors.length,
            })}
          </span>
          <span className="text-ink break-words">
            {entry === undefined
              ? ui.contributorEmpty
              : fill(ui.contributorLine, {
                  kind: entry.kind,
                  format: entry.format,
                  source: entry.sourceId,
                  checksum: entry.checksum,
                })}
          </span>
        </Card>
      )}
    </div>
  );
}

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
      hints={keyHints(hints[state.level], ui)}
      onKey={onKey}
      close={{ label: ui.close, run: () => page.back() }}
    >
      {state.level === "list" && (
        <>
          <span className="px-2 text-subtle">{ui.scope}</span>
          <RequestList page={page} state={state} />
        </>
      )}
      {state.level === "receipt" && <Receipt page={page} state={state} now={now()} />}
      {state.level === "contributors" && <Contributors state={state} />}
    </PageShell>
  );
}
