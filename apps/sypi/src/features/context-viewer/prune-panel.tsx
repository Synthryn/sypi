import type { ReactElement } from "react";
import type { SkipReason } from "../../../../../packages/runtime/src/context/prune.ts";
import type { ContextViewConfig } from "../../config/domains/context-view.ts";
import { fill } from "../../text/template.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Card } from "../../ui/surfaces.tsx";
import type { Pruner } from "./prune.ts";

const REASON: Record<SkipReason, keyof ContextViewConfig> = {
  unknown: "pruneReasonUnknown",
  "already-dropped": "pruneReasonDropped",
  "too-small": "pruneReasonSmall",
  "original-unavailable": "pruneReasonOriginal",
};

/** Preview, apply and restore of leaving old tool results out of requests, with the report. */
export function PrunePanel({ pruner }: { readonly pruner: Pruner }): ReactElement {
  const { config, theme } = useEnvironment();
  const words = config.contextView;
  const state = useStore(pruner.state, (s) => s);
  const { gap } = theme.spacing[config.density];
  const { report, selected, pending } = state;
  return (
    <Card compact={config.density === "compact"}>
      <div className={`flex flex-col ${gap}`}>
        <span className="text-ink">{words.pruneTitle}</span>
        <span className={`text-subtle break-words ${theme.typography.footnote}`}>
          {words.pruneHint}
        </span>
        <div className={`flex flex-row flex-wrap items-center gap-y-row-1 ${gap}`}>
          <Button
            testId="context-prune-plan"
            size="compact"
            label={fill(words.prunePlanLabel, { count: words.pruneKeepLast })}
            onPress={() => void pruner.planKeepLast()}
          />
          {selected.length > 0 && (
            <Button
              testId="context-prune-selected"
              size="compact"
              label={fill(words.pruneSelectedLabel, { count: selected.length })}
              onPress={() => void pruner.planSelected()}
            />
          )}
          {pending !== undefined && (
            <Button
              testId="context-prune-apply"
              size="compact"
              variant="destructive"
              label={words.pruneApplyLabel}
              onPress={() => void pruner.apply()}
            />
          )}
          <Button
            testId="context-prune-restore"
            size="compact"
            label={words.pruneRestoreLabel}
            onPress={() => void pruner.restore()}
          />
        </div>
        {state.error !== undefined && (
          <span className="text-danger break-words">{state.error}</span>
        )}
        {state.notice !== undefined && (
          <span className="text-success break-words">{state.notice}</span>
        )}
        {report !== undefined && (
          <>
            <span className="break-words">
              {fill(report.dryRun ? words.pruneWould : words.pruneDone, {
                dropped: report.dropped.length,
                skipped: report.skipped.length,
                before: report.bytesBefore,
                after: report.bytesAfter,
                tokens: report.tokensSaved,
              })}
            </span>
            {report.dropped.map((row) => (
              <div
                key={row.effectId}
                className={`flex flex-row flex-wrap items-center gap-y-row-1 ${gap}`}
              >
                <span className="flex-1 min-w-0 break-words text-subtle">
                  {fill(words.pruneRow, {
                    operation: row.operation,
                    id: row.effectId.slice(-6),
                    bytes: row.originalBytes,
                    age: row.age,
                  })}
                </span>
                {report.dryRun && (
                  <Button
                    testId={`context-prune-select-${row.effectId}`}
                    size="compact"
                    label={fill(
                      selected.includes(row.effectId)
                        ? words.pruneSelectedMark
                        : words.pruneSelectLabel,
                      { operation: row.operation },
                    )}
                    onPress={() => pruner.toggle(row.effectId)}
                  />
                )}
              </div>
            ))}
            {report.skipped.map((row) => (
              <span key={row.effectId} className="text-warning break-words">
                {fill(words.pruneSkippedRow, {
                  id: row.effectId,
                  reason: String(words[REASON[row.reason]]),
                })}
              </span>
            ))}
          </>
        )}
      </div>
    </Card>
  );
}
