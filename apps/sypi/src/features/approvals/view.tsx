import { homedir } from "node:os";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import { useRenderContext } from "sytui";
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
  type Approvals,
} from "./model.ts";
import { maskForDisplay, maskPatchForDisplay } from "../../redaction.ts";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { Button } from "../../ui/button.tsx";
import {
  ApprovalNotes,
  ArgumentLines,
  DetailToggle,
  ApprovalStatus,
  FullAnswers,
  FullCommandCard,
} from "./full-command.tsx";
import { DockActions, DockCard, DockHeader, useRoomy } from "../../ui/dock-card.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { aboveSheets, modalsOpen } from "../../ui/modals-open.ts";
import { AboveSheets, answerChord } from "./above-sheets.tsx";
import { planReview } from "./review.ts";
import { MoreMenu, type MoreItem } from "./more-menu.tsx";
import { ReviewButtons, ReviewKeys, ReviewList } from "./review-view.tsx";
import { useUiMode } from "../../slots/slot.tsx";

/** The home folder as `~`, as a shell prompt writes it. */
const tilde = (folder: string): string => {
  const home = process.env["HOME"] ?? homedir();
  return folder === home || folder.startsWith(`${home}/`)
    ? `~${folder.slice(home.length)}`
    : folder;
};

/** A command's argument line as a shell line (`$ cmd`) or its folder (`in dir`). */
const shellLine = (line: string): string =>
  line.startsWith("command: ")
    ? `$ ${line.slice(9)}`
    : line.startsWith("directory: ")
      ? `in ${tilde(line.slice(11))}`
      : line;

/** The panel above the composer: the oldest waiting approval, what it asks for, and the answers. */
export function ApprovalDock({
  client,
  approvals,
  floating = false,
}: {
  readonly client: ClientStore;
  readonly approvals: Approvals;
  /** The copy that floats above an open sheet; the other one is the inline dock and steps aside while a sheet is open. */
  readonly floating?: boolean;
}): ReactElement | null {
  const { theme, config, actions } = useEnvironment();
  const { current, queued } = useStore(client, selectApprovalQueue, sameQueue);
  const ui = useStore(approvals.ui, (state) => state);
  const { columns } = useRenderContext().viewport;
  const { touch } = useMetrics();
  const roomy = useRoomy();
  // Card actions use the compact button size, in step with the cards above.
  const tight = "compact" as const;
  const narrow = columns < config.responsive.narrowColumns;
  const wide = !narrow && columns >= config.approvals.inlineColumns;
  // The approval whose long command is shown in full.
  const [expandedId, setExpandedId] = useState<string | undefined>(undefined);
  // The approval whose diff is shown in full.
  const [diffOpenId, setDiffOpenId] = useState<string | undefined>(undefined);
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
  useEffect(() => {
    if (!shownAbove) return;
    aboveSheets.set(true);
    return () => aboveSheets.set(false);
  }, [shownAbove]);
  if (!settings.enabled || current === undefined || !visible) return null;
  // Leaving the review shows the whole diff and the usual answers for this approval.
  const leave = (): void => approvals.whole.set(current.id);

  const chords = new Map(defaultCatalog(config).actions.map((action) => [action.id, action.keys]));
  const label: Record<ApprovalChoice, string> = {
    once: settings.once,
    session: settings.session,
    always: settings.always,
    deny: settings.deny,
  };
  const detail = current.detail;
  const change = settings.showDiff ? detail?.diff : undefined;
  // The diff names the file and says what changes; the argument lines would only repeat it.
  const lines =
    detail === undefined || !settings.showArguments || change !== undefined
      ? []
      : maskForDisplay(detail.arguments, config).split("\n");
  // Minimal and zen read a command as a shell line and its folder, like their transcripts do.
  const asCommand = detail?.tool === "command";
  const fullCommand = mode === "full" && asCommand;
  const zenCommand = mode === "zen" && asCommand;
  const shown = lines.slice(0, settings.maxArgumentLines).map(asCommand ? shellLine : (l) => l);
  // The Full card names the folder first, then the command, as the transcript's card does.
  if (fullCommand) shown.sort((a, b) => Number(b.startsWith("in ")) - Number(a.startsWith("in ")));
  const hidden = lines.length - shown.length;
  const patch =
    change === undefined
      ? []
      : maskPatchForDisplay(
          change.patch,
          // A plugin names the cell or action after the path (`path · cell 3`).
          (change.patch.split("\n", 1)[0]?.replace(/^--- /u, "") ?? "").split(" · ")[0] ?? "",
          config,
        ).split("\n");
  // The first two lines name the file (the title row says it instead); the third opens the hunk and is not drawn.
  const file = patch[0]?.replace(/^--- /u, "") ?? "";
  // A plugin may already name the file in its tool title; saying it twice only crowds the row.
  const named = file !== "" && (detail?.tool ?? "").includes(file);
  const diffCut = patch.length - 3 > settings.diffLines;
  const diffShown =
    diffCut && diffOpenId !== current.id ? patch.slice(0, 3 + settings.diffLines) : patch;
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
  const wrapWidth = Math.max(10, columns - 8);
  const rowsNeeded = shown.reduce(
    (total, line) => total + Math.max(1, Math.ceil(line.length / wrapWidth)),
    0,
  );
  const cut = rowsNeeded > settings.codeRows;
  const clipped = cut && expandedId !== current.id;
  const chordLabel = (choice: ApprovalChoice): string => {
    const chord = chords.get(APPROVAL_ACTIONS[choice])?.[0];
    return settings.showKeys && !narrow && !zenCommand && chord !== undefined
      ? `${label[choice]} (${chord})`
      : label[choice];
  };
  const keyHints = [
    "\u2190\u2192 choose",
    "\u23ce confirm",
    ...choices.map(([choice]) => {
      const chord = chords.get(APPROVAL_ACTIONS[choice])?.[0];
      return chord === undefined ? choice : `${chord.toLowerCase()} ${choice}`;
    }),
  ].join(" \u00b7 ");
  const inlineChoices = wide
    ? choices
    : choices.filter(([choice]) => choice === "once" || choice === "deny");
  const menuChoices = wide
    ? []
    : choices.filter(([choice]) => choice !== "once" && choice !== "deny");
  // On wide viewports (`approvals.inlineColumns` or more) all 4 direct answers sit in DockActions; narrow screens fold
  // session/always into the secondary menu alongside by-change review and wide pattern grants.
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
    ...patterns.map((pattern) => ({
      id: `pattern:${pattern.id}`,
      testKey: `pattern-${pattern.mode}`,
      text: pattern.mode === "positions" ? settings.alwaysPositions : settings.alwaysProgram,
      note: `${settings.scopeLabel}: ${pattern.scope} ${pattern.risk}`,
      run: () => void approvals.decide(current.id, "always", pattern.id),
    })),
  ];
  const status = <ApprovalStatus hidden={hidden} sending={sending} failure={failure} />;
  const argLines = (
    <ArgumentLines lines={shown} command={asCommand} clipped={clipped} indent={minimal} />
  );
  // The panel scrolls inside its height limit; the answers stay below the scrolling part, in reach.
  const panel = fullCommand ? (
    <FullCommandCard
      title={settings.fullCommandTitle}
      waiting={settings.waiting}
      maxRows={config.layout.dockMaxRows}
      scrollBox={approvals.scrollBox}
      body={
        <>
          {queued > 0 && <span className="text-subtle">{withCount(settings.queue, queued)}</span>}
          <ApprovalNotes detail={detail} />
          {argLines}
          {cut && (
            <DetailToggle
              open={!clipped}
              onPress={() => setExpandedId(clipped ? current.id : undefined)}
            />
          )}
          {status}
        </>
      }
      answers={
        <FullAnswers
          choices={inlineChoices.map(([choice]) => choice)}
          chords={chords}
          narrow={narrow}
          size={tight}
          more={
            settings.widePatterns ? more : more.filter((item) => !item.id.startsWith("pattern:"))
          }
          approvals={approvals}
          approvalId={current.id}
        />
      }
    />
  ) : (
    <DockCard maxRows={config.layout.dockMaxRows}>
      <DockHeader
        icon="warning"
        tone="warning"
        plain={zenCommand}
        title={asCommand ? settings.commandTitle : (detail?.tool ?? current.prompt)}
        middle={
          change !== undefined && !narrow ? (
            <span className={`flex-1 min-w-0 truncate text-subtle ${theme.typography.mono}`}>
              {named ? "" : file}
            </span>
          ) : asCommand ? undefined : (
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
        : detail !== undefined &&
          !asCommand &&
          !minimal && (
            <span className={`shrink-0 text-subtle ${theme.typography.callout}`}>
              {`${settings.scopeLabel}: ${detail.scope}`}
            </span>
          )}
      <ApprovalNotes detail={detail} />
      <div ref={approvals.scrollBox} className="flex flex-col min-h-0 shrink overflow-y-auto">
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
              {diffCut && (
                <div className="flex flex-row">
                  <Button
                    testId="approval-diff-toggle"
                    label={diffOpenId === current.id ? settings.collapse : settings.expand}
                    variant="quiet"
                    size="compact"
                    iconOnly={false}
                    onPress={() =>
                      setDiffOpenId(diffOpenId === current.id ? undefined : current.id)
                    }
                  />
                </div>
              )}
            </div>
          )
        )}
        {cut && (
          <DetailToggle
            open={!clipped}
            onPress={() => setExpandedId(clipped ? current.id : undefined)}
          />
        )}
        {status}
      </div>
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
        <span className="shrink-0 text-warning break-words pl-col-2">
          {choices
            .map(([choice]) => {
              const chord = chords.get(APPROVAL_ACTIONS[choice])?.[0];
              return chord === undefined ? choice : `${chord.toLowerCase()} ${choice}`;
            })
            .join(" \u00b7 ")}
        </span>
      ) : (
        <DockActions start={zenCommand}>
          {inlineChoices.map(([choice]) => (
            <Button
              key={choice}
              testId={`approval-${choice}`}
              label={chordLabel(choice)}
              {...(zenCommand
                ? {}
                : choice === "once"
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
          {!zenCommand && <MoreMenu items={more} approvals={approvals} size={tight} />}
        </DockActions>
      )}
      {zenCommand && settings.showKeys && (
        <span className="shrink-0 text-subtle break-words">{keyHints}</span>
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
