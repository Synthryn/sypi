import { useRef, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import { useNarrow } from "../../shell/responsive.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { EmptyState, Notice, useRevealOnSelect } from "../../ui/index.ts";
import { matchesChord } from "../composer/model.ts";
import { PageShell, type PageKey } from "../page-shell.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import { FileList } from "./file-list.tsx";
import { HunkCard, type HunkAction } from "./hunk-card.tsx";
import { sameReview, selectReview } from "./model.ts";
import { selectionOf, type Review } from "./review.ts";

/** The Review changes page: file list on one side, the selected file's changes with their actions on the other. */
export function ReviewView({
  review,
  client,
}: {
  readonly review: Review;
  readonly client: ClientStore;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.changesReview;
  const ascii = config.appearance.ascii;
  const { gap } = theme.spacing[config.density];
  const { columns } = useRenderContext().viewport;
  const copy = useCopy();
  const files = useStore(client, selectReview, sameReview);
  const state = useStore(review.state, (s) => s);
  const at = selectionOf(files, state);
  // A phone-width window has no room for a column of files beside the changes: the list sits above them.
  const stacked = useNarrow();
  const listWidth = ui.showFileList && !stacked ? ui.fileListWidth : 0;
  const layout =
    ui.layout === "auto"
      ? columns - listWidth >= ui.splitMinColumns
        ? "split"
        : "unified"
      : ui.layout;
  // The changes' own width: the page less the file list and the padding around the changes.
  const compact = columns - listWidth - 2 < ui.compactActionsBelow;

  const body = useRef<DirectHandle>(null);
  const card = useRef<DirectHandle>(null);
  useRevealOnSelect(body, card, at?.hunk.id);

  const act = (action: HunkAction): void => {
    if (action === "keep") review.keep();
    else if (action === "revert") review.revert();
    else if (action === "copy") review.copy(copy);
    else if (action === "open") void review.openEditor();
    else if (action === "annotate") void review.annotate();
    else review.rework();
  };
  const onKey = (event: PageKey): boolean => {
    if (event.modifiers.length === 0 && event.key === "Escape") {
      review.close();
      return true;
    }
    const keys: readonly (readonly [string, () => void])[] = [
      [ui.keyNextFile, () => review.moveFile(1)],
      [ui.keyPrevFile, () => review.moveFile(-1)],
      [ui.keyNextHunk, () => review.moveHunk(1)],
      [ui.keyPrevHunk, () => review.moveHunk(-1)],
      [ui.keyKeep, () => act("keep")],
      [ui.keyRevert, () => act("revert")],
      [ui.keyCopy, () => act("copy")],
      [ui.keyOpen, () => act("open")],
      [ui.keyAnnotate, () => act("annotate")],
      [ui.keyRework, () => act("rework")],
    ];
    const hit = keys.find(([chord]) => chord !== "" && matchesChord(event, chord));
    hit?.[1]();
    return hit !== undefined;
  };

  const kept = files.reduce(
    (sum, file) =>
      sum + file.hunks.filter((hunk) => state.decisions[hunk.id]?.kind === "kept").length,
    0,
  );
  const totals = {
    files: files.length,
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
    hunks: files.reduce((sum, file) => sum + file.hunks.length, 0),
    kept,
  };
  const summaryLine = fill(ui.summary, totals);
  return (
    <PageShell
      title={ui.title}
      hints={ui.hints}
      onKey={onKey}
      close={{ label: ui.close, run: () => review.close() }}
    >
      {at === undefined ? (
        <div className="px-2">
          <EmptyState icon="branch" title={ui.title} hint={ui.empty} />
        </div>
      ) : (
        <>
          <span className="px-2 text-subtle">
            {ascii ? summaryLine.replaceAll("\u00b7", "-") : summaryLine}
          </span>
          <div className={`flex flex-1 min-h-0 ${stacked ? "flex-col" : "flex-row"}`}>
            {ui.showFileList && (
              <FileList
                files={files}
                selected={at.file.path}
                decisions={state.decisions}
                width={listWidth}
                stacked={stacked}
                pick={(path) => review.select(path, 0)}
              />
            )}
            <div ref={body} className={`flex flex-col flex-1 min-w-0 overflow-y-auto px-2 ${gap}`}>
              <span className={`${theme.typography.strong} text-ink truncate`}>{at.file.path}</span>
              {at.file.hunks.map((hunk, index) => {
                const decision = state.decisions[hunk.id];
                const selected = index === at.hunkIndex;
                return ui.foldKept && decision?.kind === "kept" && !selected ? (
                  <button
                    data-testid={`changes-kept-${hunk.id}`}
                    key={hunk.id}
                    className="text-left text-subtle truncate"
                    onClick={() => review.select(at.file.path, index)}
                  >
                    {fill(ui.keptHidden, { path: at.file.path, n: index + 1 })}
                  </button>
                ) : (
                  <HunkCard
                    key={hunk.id}
                    hunk={hunk}
                    path={at.file.path}
                    at={index}
                    total={at.file.hunks.length}
                    decision={decision}
                    selected={selected}
                    layout={layout}
                    compact={compact}
                    anchor={selected ? card : undefined}
                    run={(action) => {
                      review.select(at.file.path, index);
                      act(action);
                    }}
                  />
                );
              })}
            </div>
          </div>
          {state.notice !== "" && (
            <div className="px-2">
              <Notice tone="info">{state.notice}</Notice>
            </div>
          )}
        </>
      )}
    </PageShell>
  );
}
