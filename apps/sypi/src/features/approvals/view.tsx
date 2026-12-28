import { hintKey } from "../../actions/hint-keys.ts";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { AppStore } from "../../state/app-state.ts";
import { shellLine } from "./shell-line.ts";
import { useCardRoom } from "./card-room.ts";
import { defaultCatalog } from "../../actions/defaults.ts";
import type { ApprovalChoice } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  APPROVAL_ACTIONS,
  CHOICES,
  sameQueue,
  selectApprovalQueue,
  withCount,
  wrappedRows,
  isOpen,
  type Opened,
  type Approvals,
} from "./model.ts";
import { maskForApproval } from "../../redaction.ts";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { Button } from "../../ui/button.tsx";
import { DenyNote } from "./deny-note.tsx";
import {
  ApprovalNotes,
  ArgumentLines,
  DetailToggle,
  ApprovalStatus,
  maskedPatch,
  FullAnswers,
  FullCommandCard,
} from "./full-command.tsx";
import { DockActions, DockCard, DockHeader, useRoomy } from "../../ui/dock-card.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { modalsOpen, useRaised } from "../../ui/modals-open.ts";
import { AboveSheets, answerChord } from "./above-sheets.tsx";
import { planReview } from "./review.ts";
import { MoreMenu, type MoreItem } from "./more-menu.tsx";
import { ReviewButtons, ReviewKeys, ReviewList } from "./review-view.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { cardIsShort, cardRows } from "../../shell/shell-classes.ts";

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
  /** The copy that floats above an open sheet; the other one is the inline dock and steps aside while a sheet is open. */
  readonly floating?: boolean;
}): ReactElement | null {
  const { theme, config, actions } = useEnvironment();
  const { current, queued } = useStore(client, selectApprovalQueue, sameQueue);
  const ui = useStore(approvals.ui, (state) => state);
  const { columns, rows } = useRenderContext().viewport;
  const { touch } = useMetrics();
  const roomy = useRoomy();
  // The card sits beside any docked sidebar, so the answers fit the width left to it, not the window's.
  const room = useCardRoom(app, columns, rows);
  const narrow = columns < config.responsive.narrowColumns;
  const short = cardIsShort(rows);
  // Card actions take the regular button size; a short window keeps them one row.
  const tight = rows < config.responsive.compactBelowRows ? "compact" : undefined;
  const maxRows = Math.min(config.layout.dockMaxRows, cardRows(rows));
  const wide = !narrow && room >= config.approvals.inlineColumns;
  const [argsOpen, setArgsOpen] = useState<Opened>(undefined);
  const [diffOpen, setDiffOpen] = useState<Opened>(undefined);
  // The approval whose change-by-change review the person left for the whole diff (shared by both docks).
  const wholeId = useStore(approvals.whole, (value) => value);
  const settings = config.approvals;
  const overSheet = useStore(modalsOpen, (count) => count > 0);
  const mode = useUiMode();
  const minimal = mode === "minimal";
  const plan = useMemo(() => planReview(current?.detail, config), [current?.detail, config]);
  const reviewing = plan !== undefined && current !== undefined && wholeId !== current.id;
  const { review } = approvals;
  const currentId = current?.id;
  // Only the copy on screen drives the shared review: the other one is mounted but draws nothing.
  const visible = floating === overSheet;
  useEffect(() => {
    if (!visible) return;
    if (reviewing && currentId !== undefined && plan !== undefined)
      review.open(
        currentId,
        plan.hunks.map((hunk) => hunk.newText),
        settings.reviewDefault === "all",
      );
    else review.close();
  }, [visible, reviewing, currentId, plan, review, settings.reviewDefault]);
  const shownAbove = floating && overSheet && current !== undefined && settings.enabled;
  useRaised(shownAbove);
  if (!settings.enabled || current === undefined || !visible) return null;
  const leave = (): void => approvals.whole.set(current.id);

  const chords = new Map(defaultCatalog(config).actions.map((action) => [action.id, action.keys]));
  const detail = current.detail;
  const change = settings.showDiff ? detail?.diff : undefined;
  // The diff names the file and says what changes; the argument lines would only repeat it.
  const lines =
    detail === undefined || !settings.showArguments || change !== undefined
      ? []
      : maskForApproval(detail.arguments, config).split("\n");
  // Minimal reads a command as a shell line and its folder, like its transcript does.
  const asCommand = detail?.tool === "command";
  const fullCommand = mode === "full" && asCommand;
  const revealed = ui.revealed === current.id;
  const shown = (revealed ? lines : lines.slice(0, settings.maxArgumentLines)).map(
    asCommand ? shellLine : (l) => l,
  );
  // The Full card names the folder first, then the command, as the transcript's card does.
  // On a short window the command comes first: its folder may have to be scrolled to.
  if (fullCommand && !short)
    shown.sort((a, b) => Number(b.startsWith("in ")) - Number(a.startsWith("in ")));
  const hidden = lines.length - shown.length;
  const patch = maskedPatch(change?.patch, config);
  // The first two lines name the file (the title row says it instead); the third opens the hunk and is not drawn.
  const file = patch.lines[0]?.replace(/^--- /u, "") ?? "";
  // A plugin may already name the file in its tool title; saying it twice only crowds the row.
  const named = file !== "" && (detail?.tool ?? "").includes(file);
  const diffCut = patch.lines.length - 3 > settings.diffLines;
  const diffClipped = diffCut && !isOpen(diffOpen, current.id, revealed);
  const diffShown = diffClipped ? patch.lines.slice(0, 3 + settings.diffLines) : patch.lines;
  const failure = ui.failure?.approvalId === current.id ? ui.failure.reason : undefined;
  const sending = ui.sending === current.id;
  // A session grant names an exact request; a file edit has no such scope.
  const choices = CHOICES.filter(
    ([choice]) =>
      (choice !== "session" || detail?.session === true) &&
      (choice !== "always" || detail?.everyCall !== true),
  );

  const patterns = reviewing
    ? []
    : (detail?.patterns ?? []).filter((pattern) => pattern.mode !== "exact");
  // The box wraps long lines; its rows are estimated from the width the window gives it.
  const wrapWidth = Math.max(10, room - 8);
  const cut = wrappedRows(shown, wrapWidth) > settings.codeRows;
  const clipped = cut && !isOpen(argsOpen, current.id, revealed);
  // Masked, left out or cut: "Show all" comes before any Allow, by key as by click.
  const unseen =
    !revealed &&
    (detail?.hidden === true ||
      clipped ||
      hidden > 0 ||
      (detail !== undefined && maskForApproval(detail.arguments, config) !== detail.arguments) ||
      patch.masked ||
      (!reviewing && change?.truncated === true));
  approvals.held.current = unseen || (!reviewing && diffClipped) ? current.id : undefined;
  const open = (set: typeof setArgsOpen, shut: boolean): void => {
    if (!revealed) approvals.reveal(current.id);
    set({ id: current.id, open: shut });
  };
  const toggle = (unseen || cut) && (
    <DetailToggle open={!unseen && !clipped} onPress={() => open(setArgsOpen, unseen || clipped)} />
  );
  const chordLabel = (choice: ApprovalChoice): string => {
    const chord = hintKey(chords.get(APPROVAL_ACTIONS[choice]) ?? []);
    return settings.showKeys && !narrow && chord !== undefined
      ? `${settings[choice]} (${chord})`
      : settings[choice];
  };
  // Each answer takes its label and its key cap (4 cells of padding); the card keeps 7 of border, padding and page margin.
  const rowNeed = choices.reduce((sum, [choice]) => sum + chordLabel(choice).length + 4, 7);
  const fits = wide && (!fullCommand || room >= rowNeed);
  // Until the details arrive the card cannot say what it asks for: allowing it takes the menu.
  const loading = detail === undefined;
  const inline = (choice: ApprovalChoice): boolean =>
    choice === "deny" || (!loading && (fits || choice === "once"));
  const inlineChoices = choices.filter(([choice]) => inline(choice));
  const menuChoices = choices.filter(([choice]) => !inline(choice));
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
        <div className="flex flex-row shrink-0">
          <Button
            testId="approval-diff-toggle"
            label={diffClipped ? settings.expand : settings.collapse}
            variant="quiet"
            size="compact"
            iconOnly={false}
            onPress={() => open(setDiffOpen, diffClipped)}
          />
        </div>
      )}
      <ApprovalStatus hidden={hidden} sending={sending} failure={failure} />
      {noting !== undefined && (
        <DenyNote settings={settings} text={noting.text} approvals={approvals} />
      )}
    </>
  );
  const argLines = (
    <ArgumentLines lines={shown} command={asCommand} clipped={clipped} indent={minimal} />
  );
  const scope = detail !== undefined && !asCommand && !minimal && (
    <span className={`shrink-0 text-subtle ${theme.typography.callout}`}>
      {`${settings.scopeLabel}: ${detail.scope}`}
    </span>
  );
  const loadingNote = loading && <span className="shrink-0 text-subtle">{settings.loading}</span>;
  // The panel scrolls inside its height limit; a refused answer's reason and the answers stay below the scrolling part.
  const panel = fullCommand ? (
    <FullCommandCard
      title={settings.fullCommandTitle}
      waiting={settings.waiting}
      maxRows={maxRows}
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
    <DockCard maxRows={maxRows}>
      <DockHeader
        icon="warning"
        tone="warning"
        title={
          asCommand
            ? settings.commandTitle
            : (detail?.tool ?? (unnamed ? settings.title : current.prompt))
        }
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
        : !short && scope}
      {!short && <ApprovalNotes detail={detail} />}
      <div ref={approvals.scrollBox} className="flex flex-col min-h-0 shrink overflow-y-auto">
        {short && change === undefined && scope}
        {short && <ApprovalNotes detail={detail} />}
        {argLines}
        {reviewing && plan !== undefined ? (
          <ReviewList hunks={plan.hunks} masked={plan.masked} approvals={approvals} />
        ) : (
          change !== undefined && (
            <div className="flex flex-col shrink-0">
              <div className="flex flex-col bg-canvas">
                <DiffBody diff={diffShown.slice(2).join("\n")} bare />
              </div>
              {change.truncated && <span className="text-subtle">{settings.diffCut}</span>}
            </div>
          )
        )}
      </div>
      {status}
      {detail?.runsTool === true && (
        <span
          className={`shrink-0 text-subtle ${theme.typography.footnote} ${touch || roomy ? "pt-row-1" : ""}`}
        >
          {settings.runsTool}
        </span>
      )}
      {reviewing && plan !== undefined ? (
        <>
          <ReviewKeys
            approvalId={current.id}
            masked={plan.masked}
            approvals={approvals}
            onLeave={leave}
            floating={floating}
          />
          <ReviewButtons
            approvalId={current.id}
            total={plan.hunks.length}
            approvals={approvals}
            onLeave={leave}
          />
        </>
      ) : minimal ? (
        <div className="flex flex-row items-center shrink-0 gap-col-1 pl-col-2">
          {loadingNote}
          <span className="min-w-0 text-warning break-words">
            {(loading ? inlineChoices : choices)
              .map(([choice]) => {
                const chord = hintKey(chords.get(APPROVAL_ACTIONS[choice]) ?? []);
                return chord === undefined ? choice : `${chord.toLowerCase()} ${choice}`;
              })
              .join(" \u00b7 ")}
          </span>
          {loading && <MoreMenu items={more} approvals={approvals} />}
        </div>
      ) : (
        <DockActions>
          {loadingNote}
          <MoreMenu items={more} approvals={approvals} />
          {inlineChoices.toReversed().map(([choice]) => (
            <Button
              key={choice}
              testId={`approval-${choice}`}
              label={chordLabel(choice)}
              {...(choice === "once"
                ? { icon: "success" as const }
                : choice === "deny"
                  ? { icon: "danger" as const }
                  : {})}
              variant={choice === "once" ? "primary" : choice === "deny" ? "cancel" : "secondary"}
              size={tight}
              iconOnly={false}
              onPress={() => void approvals.decide(current.id, choice)}
            />
          ))}
        </DockActions>
      )}
    </DockCard>
  );
  // Behind an open sheet the inline dock would be hidden and out of reach: this copy sits last in the shell, above every sheet.
  return floating ? (
    <AboveSheets
      label={settings.title}
      onChord={(event) => answerChord(event, chords, approvals, actions)}
    >
      {panel}
    </AboveSheets>
  ) : (
    panel
  );
}
