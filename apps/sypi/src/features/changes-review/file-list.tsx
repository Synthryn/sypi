import { testIdKey } from "../../ui/test-id.ts";
import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import type { ReviewFile } from "./model.ts";
import type { Decision } from "./review.ts";
import { fill } from "../../text/template.ts";

/** The changed files with their counts; the selected one is filled, a file whose changes are all kept says so. */
export function FileList({
  files,
  selected,
  decisions,
  width,
  stacked,
  pick,
}: {
  readonly files: readonly ReviewFile[];
  readonly selected: string | undefined;
  readonly decisions: Readonly<Record<string, Decision>>;
  readonly width: number;
  /** Above the changes instead of beside them: full width, scrolling inside a few rows. */
  readonly stacked: boolean;
  readonly pick: (path: string) => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.changesReview;
  return (
    <div
      className={`flex flex-col shrink-0 border-border px-1 ${theme.typography.chrome} ${stacked ? "border-b overflow-y-auto" : "border-r"}`}
      style={stacked ? { maxHeight: `${ui.stackedListRows}rem` } : { width: `${width}ch` }}
    >
      <span className={`px-1 text-subtle ${theme.typography.strong}`}>{ui.filesHeading}</span>
      {files.map((file) => {
        const done = file.hunks.every((hunk) => decisions[hunk.id]?.kind === "kept");
        return (
          <button
            data-testid={`changes-file-${testIdKey(file.path)}`}
            key={file.path}
            className={`flex flex-row gap-1 px-1 rounded-row ${file.path === selected ? "bg-selected text-ink" : "text-subtle"}`}
            onClick={() => pick(file.path)}
          >
            <span className="flex-1 min-w-0 truncate text-left">
              {fill(ui.fileRow, { path: file.path })}
            </span>
            <span className="shrink-0">
              {fill(ui.fileCounts, { added: file.added, removed: file.removed })}
              {done && ui.fileDone !== "" ? ` ${ui.fileDone}` : ""}
            </span>
          </button>
        );
      })}
    </div>
  );
}
