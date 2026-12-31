import { hintKey } from "../../actions/hint-keys.ts";
import { useEffect, useMemo, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { AppStore } from "../../state/app-state.ts";
import { shellLine } from "./shell-line.ts";
import { cutName, useCardRoom } from "./card-room.ts";
import { defaultCatalog } from "../../actions/defaults.ts";
import type { ApprovalChoice } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  APPROVAL_ACTIONS,
  sameQueue,
  offeredChoices,
  requestKey,
  selectApprovalQueue,
  withCount,
  wrappedRows,
  type Approvals,
} from "./model.ts";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { DenyNote } from "./deny-note.tsx";
import {
  ApprovalNotes,
  ArgumentLines,
  DetailToggle,
  ApprovalStatus,
  useMasked,
  FullAnswers,
  FullCommandCard,
  RequestNotes,
  RunsToolNote,
  DockAnswers,
} from "./full-command.tsx";
import { DockCard, DockHeader, useRoomy } from "../../ui/dock-card.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { useCardRows } from "../../ui/card-rows.ts";
import { paletteOpen, useOverPage, useRaised } from "../../ui/modals-open.ts";
import { useOverSheet, AboveSheets, answerChord } from "./above-sheets.tsx";
import { planReview } from "./review.ts";
import type { MoreItem } from "./more-menu.tsx";
import { ReviewButtons, ReviewKeys, ReviewList } from "./review-view.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { cardIsShort, isShortCard, sheetCardRows, waitingRows } from "../../shell/shell-classes.ts";
import { Arm, useReadToEnd } from "./press-hold.tsx";

/** The panel above the composer: the oldest waiting approval, what it asks for, and the answers. */
export function ApprovalDock({
  client,
  approvals,
  app,
  floating = false,
}: {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly approvals: Approvals;
  /** The copy at the foot of an open sheet; the other one is the inline dock and steps aside while a sheet is open. */
  readonly floating?: boolean;
}): ReactElement | null {
  const { theme, config, actions } = useEnvironment();
  const { current, queued } = useStore(client, selectApprovalQueue, sameQueue);
  const ui = useStore(approvals.ui, (state) => state);
  const { columns } = useRenderContext().viewport;
  const rows = useCardRows();
  const { touch } = useMetrics();
  const roomy = useRoomy();
  // The card sits beside any docked sidebar, so the answers fit the width left to it, not the window's.
  const { room, fit } = useCardRoom(app);
  const narrow = columns < config.responsive.narrowColumns;
  const short = floating ? isShortCard(sheetCardRows(rows)) : cardIsShort(rows);
  const wide = !narrow && room >= config.approvals.inlineColumns;
  // The approval whose change-by-change review the person left for the whole diff (shared by both docks).
  const wholeId = useStore(approvals.whole, (value) => value);
  const settings = config.approvals;
  const overSheet = useOverSheet(current?.id, approvals.arrival);
  const overPage = useOverPage(floating);
  const palette = useStore(paletteOpen, (open) => open);
  const mode = useUiMode();
  const minimal = mode === "minimal";
  const plan = useMemo(() => planReview(current?.detail, config), [current?.detail, config]);
  const reviewing = plan !== undefined && current !== undefined && wholeId !== current.id;
  const { review } = approvals;
  const request = current === undefined ? undefined : requestKey(current);
  // The palette and the card's own menu may answer a request that could be allowed when they opened.
  const answers = (palette || approvals.menuOpen.current) && approvals.armed.current === request;
  const over = overPage && !(answers && approvals.read.current === request);
  const reading = useReadToEnd(approvals.scrollBox, floating, over);
  // Only the copy on screen drives the shared review: the other one is mounted but draws nothing.
  const visible = floating === overSheet;
  const { args, patch } = useMasked(visible ? current?.detail : undefined, config);
  useEffect(() => {
    if (!visible) return;
    if (reviewing && request !== undefined && plan !== undefined)
      review.open(
        request,
        plan.hunks.map((hunk) => hunk.newText),
        settings.reviewDefault === "all",
      );
    else review.close();
  }, [visible, reviewing, request, plan, review, settings.reviewDefault]);
  const shownAbove = floating && overSheet && current !== undefined && settings.enabled;
  useRaised(shownAbove);
  if (!settings.enabled || current === undefined || request === undefined || !visible) return null;
  const leave = (): void => approvals.whole.set(current.id);

  const chords = new Map(defaultCatalog(config).actions.map((action) => [action.id, action.keys]));
  const detail = current.detail;
  const change = settings.showDiff ? detail?.diff : undefined;
  // The diff names the file and says what changes; the argument lines would only repeat it.
  const lines =
    detail === undefined || !settings.showArguments || change !== undefined ? [] : args.split("\n");
  // Minimal reads a command as a shell line and its folder, like its transcript does.
  const asCommand = detail?.tool === "command";
  const fullCommand = mode === "full" && asCommand;
  const revealed = ui.revealed === request;
  const maxRows = waitingRows(rows, config.layout.dockMaxRows, revealed, floating);
  const shown = (revealed ? lines : lines.slice(0, settings.maxArgumentLines)).map(
    asCommand ? shellLine : (l) => l,
  );
  // The Full card names the folder first, then the command, as the transcript's card does.
  // On a short window the command comes first: its folder may have to be scrolled to.
  if (fullCommand && !short)
    shown.sort((a, b) => Number(b.startsWith("in ")) - Number(a.startsWith("in ")));
  const hidden = lines.length - shown.length;
  // The first two lines name the file (the title row says it instead); the third opens the hunk and is not drawn.
  const file = patch.lines[0]?.replace(/^--- /u, "") ?? "";
  // A plugin may already name the file in its tool title; saying it twice only crowds the row.
  const named = file !== "" && (detail?.tool ?? "").includes(file);
  const diffCut = patch.lines.length - 3 > settings.diffLines;
  const diffClipped = diffCut && !revealed;
  const diffShown = diffClipped ? patch.lines.slice(0, 3 + settings.diffLines) : patch.lines;
  const failure = ui.failure?.approvalId === current.id ? ui.failure.reason : undefined;
  const choices = offeredChoices(detail);

  const patterns = reviewing
    ? []
    : (detail?.patterns ?? []).filter((pattern) => pattern.mode !== "exact");
  // The box wraps long lines; its rows are estimated from the width the window gives it.
  const wrapWidth = Math.max(10, room - 8);
  const cut = wrappedRows(shown, wrapWidth) > settings.codeRows;
  const clipped = cut && !revealed;
  const whole = !clipped && hidden === 0 && (reviewing || !diffClipped);
  const bodied = detail !== undefined && (lines.length > 0 || change !== undefined || !asCommand);
  // A resized window is laid out once with the old height: what that showed was not read.
  const subject = `${request} ${maxRows}`;
  const read = reading(bodied ? subject : undefined, whole);
  const bodyKey = `${subject} ${whole}`;
  // What stands around the request scrolls with it where its lines wrap to too many rows.
  const tucked = short || (read.crowded && (narrow || !roomy));
  // Masked, left out or cut: "Show all" comes before any Allow, by key as by click.
  const unseen =
    !revealed &&
    (detail?.hidden === true ||
      clipped ||
      hidden > 0 ||
      (detail !== undefined && args !== detail.arguments) ||
      patch.masked ||
      (!reviewing && change?.truncated === true));
  approvals.held.current = unseen || (!reviewing && diffClipped) ? request : undefined;
  approvals.read.current = read.unread ? "" : request;
  const turn = (): void => (revealed ? approvals.fold() : approvals.reveal(request));
  const toggle = (unseen || cut) && <DetailToggle open={revealed} onPress={turn} />;
  const chordLabel = (choice: ApprovalChoice): string => {
    const chord = hintKey(chords.get(APPROVAL_ACTIONS[choice]) ?? []);
    return settings.showKeys && !narrow && chord !== undefined
      ? `${settings[choice]} (${chord})`
      : settings[choice];
  };
  const fits = wide && fit(choices, chordLabel, fullCommand);
  // Until the details arrive the card cannot say what it asks for: it can only be denied.
  const loading = detail === undefined;
  const inline = (choice: ApprovalChoice): boolean =>
    choice === "deny" || (!loading && (fits || choice === "once"));
  const inlineChoices = choices.filter(([choice]) => inline(choice));
  const menuChoices = loading ? [] : choices.filter(([choice]) => !inline(choice));
  const more: MoreItem[] = [
    ...menuChoices.map(([choice]) => ({
      id: choice,
      text: chordLabel(choice),
      run: () => void approvals.decide(current.id, choice),
    })),
    ...(plan === undefined
      ? []
      : [
          {
            id: "by-change",
            text: settings.reviewByChange,
            run: () => approvals.whole.set(undefined),
          },
        ]),
    ...(asCommand
      ? [
          {
            id: "deny-note",
            text: settings.denyNote,
            run: () => approvals.startNote(current.id),
          },
        ]
      : []),
    ...patterns.map((pattern) => ({
      id: `pattern:${pattern.id}`,
      testKey: `pattern-${pattern.mode}`,
      text: pattern.mode === "positions" ? settings.alwaysPositions : settings.alwaysProgram,
      note: `${settings.scopeLabel}: ${pattern.scope} ${pattern.risk}`,
      run: () => void approvals.decide(current.id, "always", pattern.id),
    })),
  ];
  // Without its call the runtime has no name for the request, only its id.
  const unnamed = loading && current.prompt === current.id;
  const noting = ui.note?.approvalId === current.id ? ui.note : undefined;
  // Outside the scrolling part: a button in it takes the focus and scrolls the warnings above it away.
  const status = (
    <>
      {toggle}
      {change !== undefined && !reviewing && diffCut && (
        <DetailToggle testId="approval-diff-toggle" open={!diffClipped} onPress={turn} />
      )}
      <ApprovalStatus hidden={hidden} sending={ui.sending === current.id} failure={failure} />
      {noting !== undefined && (
        <DenyNote settings={settings} text={noting.text} approvals={approvals} />
      )}
    </>
  );
  const argLines = (
    <ArgumentLines lines={shown} command={asCommand} clipped={clipped} indent={minimal} />
  );
  const title = asCommand
    ? settings.commandTitle
    : (detail?.tool ?? (unnamed ? settings.title : current.prompt));
  const fullName = cutName(
    room,
    title,
    change && { file: named ? "" : file, narrow, ...change },
    queued > 0 ? [withCount(settings.queue, queued)] : [],
  );
  const nameLine = fullName !== "" && (
    <span className={`shrink-0 break-words text-ink ${theme.typography.mono}`}>{fullName}</span>
  );
  const runsTool = detail?.runsTool === true && (
    <RunsToolNote air={!tucked && !read.crowded && (touch || roomy)} />
  );
  const scope = detail !== undefined && !asCommand && !minimal && change === undefined && (
    <span className={`shrink-0 text-subtle ${theme.typography.callout}`}>
      {`${settings.scopeLabel}: ${detail.scope}`}
    </span>
  );
  // The panel scrolls inside its height limit; a refused answer's reason and the answers stay below the scrolling part.
  const panel = fullCommand ? (
    <FullCommandCard
      key={current.id}
      track={read.track}
      moreBelow={read.moreBelow}
      bodyKey={bodyKey}
      title={settings.fullCommandTitle}
      waiting={settings.waiting}
      maxRows={maxRows}
      crowded={read.crowded}
      scrollBox={approvals.scrollBox}
      body={
        <>
          {queued > 0 && <span className="text-subtle">{withCount(settings.queue, queued)}</span>}
          <ApprovalNotes detail={detail} />
          {argLines}
        </>
      }
      status={status}
      answers={
        <FullAnswers
          choices={inlineChoices.map(([choice]) => choice)}
          chords={chords}
          narrow={narrow}
          more={
            settings.widePatterns ? more : more.filter((item) => !item.id.startsWith("pattern:"))
          }
          approvals={approvals}
          approvalId={current.id}
        />
      }
    />
  ) : (
    <DockCard key={current.id} maxRows={maxRows} oneRow={read.crowded} crowded={read.crowded}>
      <DockHeader
        icon="warning"
        tone="warning"
        title={title}
        middle={
          change !== undefined && !narrow ? (
            <span className={`flex-1 min-w-0 truncate text-subtle ${theme.typography.mono}`}>
              {named ? "" : file}
            </span>
          ) : asCommand || unnamed ? undefined : (
            <span className={`flex-1 min-w-0 truncate ${theme.typography.footnote}`}>
              {settings.title}
            </span>
          )
        }
      >
        {change !== undefined && (
          <>
            <span className="text-success">{`+${change.added}`}</span>
            <span className="text-danger">{`-${change.removed}`}</span>
          </>
        )}
        {queued > 0 && <Chip text={withCount(settings.queue, queued)} />}
      </DockHeader>
      {change !== undefined
        ? narrow &&
          !named && (
            <span className={`truncate shrink-0 text-subtle ${theme.typography.mono}`}>{file}</span>
          )
        : !tucked && scope}
      {!tucked && <ApprovalNotes detail={detail} />}
      <div
        key={bodyKey}
        ref={approvals.scrollBox}
        className={`flex flex-col shrink overflow-y-auto ${bodied ? "min-h-[1rem]" : "min-h-0"}`}
        {...read.track}
      >
        {nameLine}
        {tucked && scope}
        {tucked && <ApprovalNotes detail={detail} />}
        <RequestNotes detail={detail} always={!reviewing && scope === false} />
        {argLines}
        {reviewing && plan !== undefined ? (
          <ReviewList hunks={plan.hunks} masked={plan.masked} approvals={approvals} />
        ) : (
          change !== undefined && (
            <div className="flex flex-col shrink-0">
              <div className="flex flex-col bg-canvas">
                <DiffBody diff={diffShown.slice(2).join("\n")} bare whole />
              </div>
              {change.truncated && <span className="text-subtle">{settings.diffCut}</span>}
            </div>
          )
        )}
        {tucked && runsTool}
      </div>
      {read.moreBelow}
      {status}
      {!tucked && runsTool}
      {reviewing && plan !== undefined ? (
        <>
          <ReviewKeys
            key={request}
            approvalId={current.id}
            masked={plan.masked}
            approvals={approvals}
            onLeave={leave}
            floating={floating}
          />
          <ReviewButtons
            approvalId={current.id}
            total={plan.hunks.length}
            flush={read.moreBelow !== false}
            approvals={approvals}
            onLeave={leave}
          />
        </>
      ) : (
        <DockAnswers
          minimal={minimal}
          loading={loading}
          flush={read.moreBelow !== false}
          choices={choices.map(([choice]) => choice)}
          inline={inlineChoices.map(([choice]) => choice)}
          chords={chords}
          label={chordLabel}
          more={more}
          approvals={approvals}
          approvalId={current.id}
        />
      )}
    </DockCard>
  );
  // Behind an open sheet the inline dock would be hidden and out of reach: this copy is drawn in the sheet.
  // Opening the card, or other details on it, starts the guard again: a key still held down must not answer what just appeared.
  const armed = (
    <>
      <Arm
        key={`guard-${request}-${revealed}-${read.shown}`}
        approvals={approvals}
        request={read.shown ? request : ""}
        millis={config.ask.permissionGuardMillis}
      />
      {panel}
    </>
  );
  return floating ? (
    <AboveSheets
      label={settings.title}
      onChord={(event) => answerChord(event, chords, approvals, actions)}
    >
      {armed}
    </AboveSheets>
  ) : (
    armed
  );
}
