import type { ReactElement, Ref } from "react";
import type { DirectHandle } from "sytui";
import type { ChangesReviewConfig } from "../../config/domains/changes-review.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { fill } from "../session-commands/model.ts";
import { Button, Chip } from "../ui.tsx";
import type { ReviewHunk } from "./model.ts";
import type { Decision } from "./review.ts";

export type HunkAction = "keep" | "revert" | "copy" | "open" | "rework";

function StatusChip({
  ui,
  decision,
}: {
  readonly ui: ChangesReviewConfig;
  readonly decision: Decision | undefined;
}): ReactElement | null {
  if (decision === undefined) return null;
  if (decision.kind === "kept") return <Chip tone="success">{ui.keptStatus}</Chip>;
  if (decision.kind === "reverted") return <Chip tone="success">{ui.revertedStatus}</Chip>;
  if (decision.kind === "revert-sent") return <Chip tone="info">{ui.revertSentStatus}</Chip>;
  return <Chip tone="danger">{fill(ui.revertFailedStatus, { reason: decision.reason })}</Chip>;
}

/** One change: its heading and status, the actions the settings leave on, and the diff. */
export function HunkCard({
  hunk,
  at,
  total,
  decision,
  selected,
  layout,
  anchor,
  run,
}: {
  readonly hunk: ReviewHunk;
  readonly at: number;
  readonly total: number;
  readonly decision: Decision | undefined;
  readonly selected: boolean;
  readonly layout: "unified" | "split";
  /** Set on the selected card so the page can scroll it into view. */
  readonly anchor: Ref<DirectHandle> | undefined;
  readonly run: (action: HunkAction) => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.changesReview;
  const { gap } = theme.spacing[config.density];
  const buttons: readonly (readonly [boolean, HunkAction, string])[] = [
    [ui.allowKeep, "keep", decision?.kind === "kept" ? ui.unkeepLabel : ui.keepLabel],
    [ui.allowRevert, "revert", ui.revertLabel],
    [ui.allowCopy, "copy", ui.copyLabel],
    [ui.allowOpen, "open", ui.openLabel],
    [ui.allowRework, "rework", ui.reworkLabel],
  ];
  return (
    <div
      {...(anchor === undefined ? {} : { ref: anchor })}
      className={`flex flex-col w-full border bg-surface ${theme.radius.card} ${selected ? "border-accent" : "border-border"}`}
    >
      <div className={`flex flex-row items-center px-2 ${gap}`}>
        <span className={`shrink-0 ${theme.typography.strong} text-ink`}>
          {fill(ui.hunkHeading, {
            n: at + 1,
            total,
            added: hunk.added,
            removed: hunk.removed,
          })}
        </span>
        <StatusChip ui={ui} decision={decision} />
        <div className="flex flex-row flex-wrap flex-1 justify-end">
          {buttons
            .filter(([on, , label]) => on && label !== "")
            .map(([, action, label]) => (
              <Button
                key={action}
                kind={action === "keep" && selected ? "soft" : "ghost"}
                tab={false}
                onClick={() => run(action)}
              >
                {label}
              </Button>
            ))}
        </div>
      </div>
      <DiffBody
        diff={[hunk.header, ...hunk.lines].join("\n")}
        bare
        mode={layout}
        context={ui.context}
      />
    </div>
  );
}
