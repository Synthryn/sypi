import { useContext, type ReactElement } from "react";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Badge, List, ListRow, Refocus, testIdKey } from "../../ui/index.ts";
import type { ReviewFile } from "./model.ts";
import type { Decision } from "./review.ts";

const ASCII_ONLY = /^[\x20-\x7e]*$/u;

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
  const refocus = useContext(Refocus);
  const ui = config.changesReview;
  const ascii = config.appearance.ascii;
  const doneMark = ascii && !ASCII_ONLY.test(ui.fileDone) ? theme.icons.success : ui.fileDone;
  return (
    <div
      className={`flex flex-col shrink-0 border-border px-1 ${theme.typography.chrome} ${stacked ? "border-b overflow-y-auto" : "border-r"}`}
      style={stacked ? { maxHeight: `${ui.stackedListRows}rem` } : { width: `${width}ch` }}
    >
      <span className={`px-1 text-subtle ${theme.typography.strong}`}>{ui.filesHeading}</span>
      <List label={ui.filesHeading}>
        {files.map((file) => {
          const done = file.hunks.every((hunk) => decisions[hunk.id]?.kind === "kept");
          const isSelected = file.path === selected;
          return (
            <ListRow
              key={file.path}
              testId={`changes-file-${testIdKey(file.path)}`}
              selected={isSelected}
              plain="inset"
              onPress={() => {
                pick(file.path);
                refocus();
              }}
            >
              <span className="flex-1 min-w-0 truncate text-left">
                {fill(ui.fileRow, { path: file.path })}
              </span>
              <span className="shrink-0">
                {fill(ui.fileCounts, { added: file.added, removed: file.removed })}
              </span>
              {done && doneMark !== "" && <Badge tone="success">{doneMark}</Badge>}
            </ListRow>
          );
        })}
      </List>
    </div>
  );
}
