import { useEffect, useMemo, useState, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import { defaultCatalog } from "../../actions/defaults.ts";
import type { ApprovalChoice } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { columnGap } from "../../shell/responsive.ts";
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
import { Button, Chip, type ButtonKind } from "../ui.tsx";
import { planReview } from "./review.ts";
import { ReviewButtons, ReviewKeys, ReviewList } from "./review-view.tsx";

/** The panel above the composer: the oldest waiting approval, what it asks for, and the answers. */
export function ApprovalDock({
  client,
  approvals,
}: {
  readonly client: ClientStore;
  readonly approvals: Approvals;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const { current, queued } = useStore(client, selectApprovalQueue, sameQueue);
  const ui = useStore(approvals.ui, (state) => state);
  const { columns } = useRenderContext().viewport;
  const narrow = columns < config.responsive.narrowColumns;
  // The approval whose long command is shown in full.
  const [expandedId, setExpandedId] = useState<string | undefined>(undefined);
  // The approval whose diff is shown in full.
  const [diffOpenId, setDiffOpenId] = useState<string | undefined>(undefined);
  // The approval whose change-by-change review the person left for the whole diff.
  const [wholeId, setWholeId] = useState<string | undefined>(undefined);
  const settings = config.approvals;
  const plan = useMemo(() => planReview(current?.detail, config), [current?.detail, config]);
  const reviewing = plan !== undefined && current !== undefined && wholeId !== current.id;
  const { review } = approvals;
  useEffect(() => {
    if (reviewing && current !== undefined && plan !== undefined)
      review.open(
        current.id,
        plan.hunks.map((hunk) => hunk.newText),
        settings.reviewDefault === "all",
      );
    else review.close();
  }, [reviewing, current?.id, plan, review, settings.reviewDefault]);
  if (!settings.enabled || current === undefined) return null;
  // Leaving the review shows the whole diff and the usual answers for this approval.
  const leave = (): void => setWholeId(current.id);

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

  const kinds: Readonly<Record<ApprovalChoice, ButtonKind>> = {
    once: "primary",
    session: "secondary",
    always: "secondary",
    deny: "danger",
  };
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
  // The panel scrolls inside its height limit; the answers stay below the scrolling part, in reach.
  return (
    <div className={`flex flex-col px-1 min-h-0 shrink max-h-[${config.layout.dockMaxRows}rem]`}>
      <div
        className={`flex flex-col min-h-0 shrink border border-warning bg-surface px-3 py-0 ${theme.radius.card} ${theme.typography.body}`}
      >
        <div className={`flex flex-row items-center shrink-0 ${gap}`}>
          <Chip tone="warning">{settings.title}</Chip>
          <span className={`${theme.typography.strong} text-ink`}>
            {detail?.tool ?? current.prompt}
          </span>
          {change === undefined ? (
            <span className="flex-1" />
          ) : (
            <span className={`flex-1 min-w-0 truncate text-subtle ${theme.typography.mono}`}>
              {file}
            </span>
          )}
          {change !== undefined && (
            <>
              <span className="text-success">{`+${change.added}`}</span>
              <span className="text-danger">{`-${change.removed}`}</span>
            </>
          )}
          {queued > 0 && <Chip>{withCount(settings.queue, queued)}</Chip>}
        </div>
        {detail !== undefined && change === undefined && (
          <span className="text-subtle shrink-0">{`${settings.scopeLabel}: ${detail.scope}`}</span>
        )}
        {detail?.createsFolders !== undefined && (
          <span className="text-warning shrink-0">
            {settings.createsFolder.replace("{folders}", detail.createsFolders.join(", "))}
          </span>
        )}
        <div ref={approvals.scrollBox} className="flex flex-col min-h-0 shrink overflow-y-auto">
          {shown.length > 0 && (
            <div
              className={`flex flex-col px-2 bg-canvas overflow-y-auto ${theme.radius.control} ${clipped ? `max-h-[${settings.codeRows}rem]` : ""}`}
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
                  <button
                    className={`self-start text-accent ${theme.typography.chrome}`}
                    onClick={() =>
                      setDiffOpenId(diffOpenId === current.id ? undefined : current.id)
                    }
                  >
                    {diffOpenId === current.id ? settings.collapse : settings.expand}
                  </button>
                )}
              </div>
            )
          )}
          {cut && (
            <button
              className={`self-start text-accent ${theme.typography.chrome}`}
              onClick={() => setExpandedId(clipped ? current.id : undefined)}
            >
              {clipped ? settings.expand : settings.collapse}
            </button>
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
            className={`flex flex-row flex-wrap items-center shrink-0 ${change === undefined ? "pt-1" : ""} ${columnGap(gap)}`}
          >
            {choices.map(([choice]) => {
              const chord = chords.get(APPROVAL_ACTIONS[choice])?.[0];
              return (
                <Button
                  key={choice}
                  kind={kinds[choice]}
                  onClick={() => void approvals.decide(current.id, choice)}
                >
                  {settings.showKeys && !narrow && chord !== undefined
                    ? `${label[choice]} (${chord})`
                    : label[choice]}
                </Button>
              );
            })}
            {plan !== undefined && (
              <Button kind="ghost" onClick={() => setWholeId(undefined)}>
                {settings.reviewByChange}
              </Button>
            )}
          </div>
        )}
        {patterns.map((pattern) => (
          <div key={pattern.id} className={`flex flex-row items-start shrink-0 pt-1 ${gap}`}>
            <Button onClick={() => void approvals.decide(current.id, "always", pattern.id)}>
              {pattern.mode === "positions" ? settings.alwaysPositions : settings.alwaysProgram}
            </Button>
            <p className="flex-1 min-w-0 text-subtle break-words">
              {`${settings.scopeLabel}: ${pattern.scope} `}
              <span className={pattern.highRisk ? "text-warning" : "text-subtle"}>
                {pattern.risk}
              </span>
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
