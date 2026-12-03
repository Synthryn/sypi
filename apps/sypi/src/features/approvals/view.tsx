import { useEffect, useMemo, useState, type ReactElement } from "react";
import { Menu, MenuItem, MenuTrigger, Popover, useRenderContext } from "sytui";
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
import { Button, IconButton } from "../../ui/button.tsx";
import { OnCardProvider } from "../../ui/ground.ts";
import { Chip } from "../../ui/surfaces.tsx";
import { Icon } from "../../ui/icon.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { aboveSheets, modalsOpen } from "../../ui/modals-open.ts";
import { px, py } from "../../ui/space.ts";
import { AboveSheets, answerChord } from "./above-sheets.tsx";
import { planReview } from "./review.ts";
import { ReviewButtons, ReviewKeys, ReviewList } from "./review-view.tsx";

/** Rows beyond the compact breakpoint a window needs before the dock pads itself. */
const ROOMY_EXTRA_ROWS = 8;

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
  const { columns, rows } = useRenderContext().viewport;
  const { page, touch, buttonRows } = useMetrics();
  // Card actions take the regular button size; a short window keeps them one row.
  const tight = rows < config.responsive.compactBelowRows ? "compact" : undefined;
  const narrow = columns < config.responsive.narrowColumns;
  // The card gets a row of air above and below only where the window has rows to spare: the answers must stay on screen.
  const roomy = rows >= config.responsive.compactBelowRows + ROOMY_EXTRA_ROWS;
  const air = roomy ? py(1) : py(0);
  // The approval whose long command is shown in full.
  const [expandedId, setExpandedId] = useState<string | undefined>(undefined);
  // The approval whose diff is shown in full.
  const [diffOpenId, setDiffOpenId] = useState<string | undefined>(undefined);
  // The approval whose change-by-change review the person left for the whole diff (shared by both docks).
  const wholeId = useStore(approvals.whole, (value) => value);
  const settings = config.approvals;
  const overSheet = useStore(modalsOpen, (count) => count > 0);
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

  const { gap } = theme.spacing[config.density];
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
  const shown = lines.slice(0, settings.maxArgumentLines);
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
    return settings.showKeys && !narrow && chord !== undefined
      ? `${label[choice]} (${chord})`
      : label[choice];
  };
  // The answers beyond Allow and Deny sit in a menu: for the session, always, by change, a grant.
  const more: {
    readonly id: string;
    readonly text: string;
    readonly note?: string;
    /** Stands for `id` in the test id when that is volatile (a pattern's id differs per home). */
    readonly testKey?: string;
    readonly run: () => void;
  }[] = [
    ...choices
      .filter(([choice]) => choice !== "once" && choice !== "deny")
      .map(([choice]) => ({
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
  // The panel scrolls inside its height limit; the answers stay below the scrolling part, in reach.
  const panel = (
    <div
      className={`flex flex-col ${px(page)} ${roomy ? "pb-row-1" : ""} min-h-0 shrink max-h-[${config.layout.dockMaxRows}rem]`}
    >
      {/* No entrance motion: a button that moves a row after it appears is missed by a press. */}
      <div className="flex flex-col min-h-0 shrink">
        <OnCardProvider value>
          <div
            className={`flex flex-col min-h-0 shrink bg-raised ${px(2)} ${air} rounded-dialog ${theme.typography.body}`}
          >
            <div className={`flex flex-row items-center shrink-0 ${gap}`}>
              <div className={`shrink-0 flex flex-row px-1 bg-warning-soft rounded-control`}>
                <Icon name="warning" className="text-warning" />
              </div>
              <span className={`min-w-0 truncate shrink ${theme.typography.strong} text-ink`}>
                {detail?.tool ?? current.prompt}
              </span>
              {change !== undefined && !narrow ? (
                <span className={`flex-1 min-w-0 truncate text-subtle ${theme.typography.mono}`}>
                  {named ? "" : file}
                </span>
              ) : (
                <span className={`flex-1 min-w-0 truncate ${theme.typography.footnote}`}>
                  {settings.title}
                </span>
              )}
              {change !== undefined && (
                <>
                  <span className="text-success">{`+${change.added}`}</span>
                  <span className="text-danger">{`-${change.removed}`}</span>
                </>
              )}
              {queued > 0 && <Chip text={withCount(settings.queue, queued)} />}
            </div>
            {change !== undefined
              ? narrow &&
                !named && (
                  <span className={`truncate shrink-0 text-subtle ${theme.typography.mono}`}>
                    {file}
                  </span>
                )
              : detail !== undefined && (
                  <span className={`shrink-0 text-subtle ${theme.typography.callout}`}>
                    {`${settings.scopeLabel}: ${detail.scope}`}
                  </span>
                )}
            {detail?.unavailable !== undefined && (
              <span className={`shrink-0 text-subtle ${theme.typography.callout}`}>
                {detail.unavailable}
              </span>
            )}
            {detail?.critical !== undefined && (
              <span className="text-danger shrink-0">
                {settings.criticalLabel.replace("{reason}", detail.critical)}
              </span>
            )}
            {detail?.createsFolders !== undefined && (
              <span className="text-warning shrink-0">
                {settings.createsFolder.replace("{folders}", detail.createsFolders.join(", "))}
              </span>
            )}
            {detail?.runsTool === true && (
              <span className={`text-subtle ${theme.typography.callout}`}>{settings.runsTool}</span>
            )}
            <div ref={approvals.scrollBox} className="flex flex-col min-h-0 shrink overflow-y-auto">
              {shown.length > 0 && (
                <div
                  className={`flex flex-col overflow-y-auto ${clipped ? `max-h-[${settings.codeRows}rem]` : ""}`}
                >
                  {shown.map((line, index) => (
                    <span key={index} className={`${theme.typography.mono} text-ink break-words`}>
                      {line}
                    </span>
                  ))}
                </div>
              )}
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
                <div className="flex flex-row">
                  <Button
                    testId="approval-detail-toggle"
                    label={clipped ? settings.expand : settings.collapse}
                    variant="quiet"
                    size="compact"
                    iconOnly={false}
                    onPress={() => setExpandedId(clipped ? current.id : undefined)}
                  />
                </div>
              )}
              {hidden > 0 && (
                <span className="text-subtle">{withCount(settings.overflow, hidden)}</span>
              )}
              {sending && <span className="text-subtle">{settings.sending}</span>}
              {failure !== undefined && (
                <span className="text-danger">{`${settings.failed}: ${failure}`}</span>
              )}
            </div>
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
            ) : (
              <div
                className={`flex flex-row items-center shrink-0 gap-2 ${touch || roomy ? "pt-row-1" : ""}`}
              >
                <Button
                  testId="approval-once"
                  label={chordLabel("once")}
                  icon="success"
                  variant="primary"
                  size={tight}
                  iconOnly={false}
                  onPress={() => void approvals.decide(current.id, "once")}
                />
                <Button
                  testId="approval-deny"
                  label={chordLabel("deny")}
                  icon="danger"
                  variant="cancel"
                  size={tight}
                  iconOnly={false}
                  onPress={() => void approvals.decide(current.id, "deny")}
                />
                {more.length > 0 && (
                  <MenuTrigger
                    onOpenChange={(open) => {
                      if (open) approvals.menuOpen.current = true;
                      else setTimeout(() => void (approvals.menuOpen.current = false), 0);
                    }}
                  >
                    <IconButton
                      icon="more"
                      variant="secondary"
                      size={tight}
                      testId="approval-more"
                      label={settings.moreLabel}
                      onPress={() => undefined}
                    />
                    <Popover
                      placement="top end"
                      className={`flex flex-col bg-raised rounded-card ${theme.elevation.popover} px-1`}
                    >
                      <Menu
                        aria-label={settings.moreLabel}
                        className="flex flex-col"
                        onAction={(key) => more.find((item) => item.id === key)?.run()}
                      >
                        {more.map((item) => (
                          <MenuItem
                            key={item.id}
                            id={item.id}
                            data-testid={`approval-more-${item.testKey ?? item.id}`}
                            textValue={item.text}
                            className={`flex flex-col px-2 rounded-row text-ink data-[hovered]:bg-surface data-[focus-visible]:bg-selected ${touch ? `justify-center min-h-[${buttonRows}rem]` : ""}`}
                          >
                            <span>{item.text}</span>
                            {item.note === undefined ? null : (
                              <span className={theme.typography.footnote}>{item.note}</span>
                            )}
                          </MenuItem>
                        ))}
                      </Menu>
                    </Popover>
                  </MenuTrigger>
                )}
              </div>
            )}
          </div>
        </OnCardProvider>
      </div>
    </div>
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
