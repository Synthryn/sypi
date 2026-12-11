import { useContext, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "sytui";
import type { ChangesReviewConfig } from "../../config/domains/changes-review.ts";
import { columnGap, useNarrow } from "../../shell/responsive.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { Refocus } from "../../ui/page-focus.ts";
import { Button } from "../../ui/button.tsx";
import { Card, Chip } from "../../ui/surfaces.tsx";
import { canAnnotate } from "../annotate/index.tsx";
import { useContextTarget } from "../context-menu/target.ts";
import type { ReviewHunk } from "./model.ts";
import { diffTarget, type Decision } from "./review.ts";
import { fill } from "../../text/template.ts";

export type HunkAction = "keep" | "revert" | "copy" | "open" | "annotate" | "rework";

function StatusChip({
  ui,
  decision,
}: {
  readonly ui: ChangesReviewConfig;
  readonly decision: Decision | undefined;
}): ReactElement | null {
  if (decision === undefined) return null;
  if (decision.kind === "kept") return <Chip tone="success" text={ui.keptStatus} />;
  if (decision.kind === "reverted") return <Chip tone="success" text={ui.revertedStatus} />;
  return <Chip tone="danger" text={fill(ui.revertFailedStatus, { reason: decision.reason })} />;
}

/** One change: its heading and status, the actions the settings leave on, and the diff. */
export function HunkCard({
  hunk,
  path,
  at,
  total,
  decision,
  selected,
  layout,
  compact,
  anchor,
  run,
}: {
  readonly hunk: ReviewHunk;
  /** The file the change is in. */
  readonly path: string;
  readonly at: number;
  readonly total: number;
  readonly decision: Decision | undefined;
  readonly selected: boolean;
  readonly layout: "unified" | "split";
  /** Too narrow for the action words: the buttons show their keys so they stay on one line. */
  readonly compact: boolean;
  /** Set on the selected card so the page can scroll it into view. */
  readonly anchor: Ref<DirectHandle> | undefined;
  readonly run: (action: HunkAction) => void;
}): ReactElement {
  const refocus = useContext(Refocus);
  const target = useContextTarget("diff", { note: diffTarget(path, hunk) });
  const { config, theme, actions: registry } = useEnvironment();
  const ui = config.changesReview;
  const { gap } = theme.spacing[config.density];
  // On a phone-width window the words wrap onto a row of their own: a bare key says nothing to a thumb.
  const stack = useNarrow();
  const buttons: readonly (readonly [boolean, HunkAction, string, string])[] = [
    [ui.allowKeep, "keep", decision?.kind === "kept" ? ui.unkeepLabel : ui.keepLabel, ui.keyKeep],
    [ui.allowRevert, "revert", ui.revertLabel, ui.keyRevert],
    [ui.allowCopy, "copy", ui.copyLabel, ui.keyCopy],
    [ui.allowOpen, "open", ui.openLabel, ui.keyOpen],
    [
      ui.allowAnnotate && config.annotate.enabled && canAnnotate(registry),
      "annotate",
      config.annotate.label,
      ui.keyAnnotate,
    ],
    [ui.allowRework, "rework", ui.reworkLabel, ui.keyRework],
  ];
  const actions = buttons
    .filter(([on, , label]) => on && label !== "")
    .map(([, action, label, key]) =>
      compact && !stack && key !== "" ? (
        <button
          data-testid={`changes-hunk-${action}`}
          key={action}
          tabIndex={-1}
          className={`px-1 shrink-0 rounded-row ${action === "keep" && selected ? "bg-selected text-accent font-semibold" : "text-subtle"}`}
          onClick={() => {
            run(action);
            refocus();
          }}
        >
          {fill(ui.compactActionLabel, { key })}
        </button>
      ) : (
        <Button
          key={action}
          size="compact"
          variant={action === "keep" && selected ? "primary" : "quiet"}
          tabStop={false}
          refocus
          label={label}
          onPress={() => run(action)}
        />
      ),
    );
  return (
    <div {...(anchor === undefined ? {} : { ref: anchor })}>
      <Card
        {...target}
        compact
        fill="bg-surface"
        outline={selected ? "border-accent" : "border-border"}
        className="w-full"
      >
        <div className={`flex flex-row items-center ${gap} ${compact ? "" : "flex-wrap"}`}>
          <span
            className={`${compact ? "min-w-0 truncate" : "shrink-0"} ${theme.typography.strong} text-ink`}
          >
            {fill(ui.hunkHeading, {
              n: at + 1,
              total,
              added: hunk.added,
              removed: hunk.removed,
            })}
          </span>
          {!compact && <StatusChip ui={ui} decision={decision} />}
          {!stack && (
            <div
              className={`flex flex-row flex-1 justify-end ${compact ? "flex-nowrap shrink-0" : "flex-wrap"}`}
            >
              {actions}
            </div>
          )}
        </div>
        {stack && <div className={`flex flex-row flex-wrap px-2 ${columnGap(gap)}`}>{actions}</div>}
        {compact && decision !== undefined && (
          <div className={`flex flex-row flex-wrap px-2 ${gap}`}>
            <StatusChip ui={ui} decision={decision} />
          </div>
        )}
        <DiffBody
          diff={[hunk.header, ...hunk.lines].join("\n")}
          bare
          mode={layout}
          context={ui.context}
        />
      </Card>
    </div>
  );
}
