import type { ReactElement } from "react";
import { DiffView } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";

/**
 * A change built from old/new text or a replacement is bare `-`/`+` lines; the diff view reads
 * hunks, so such a change gets one header covering all of it.
 */
export function asPatch(diff: string): string {
  const lines = diff.split("\n");
  if (lines.some((line) => line.startsWith("@@"))) return diff;
  const count = (marks: string) => lines.filter((line) => marks.includes(line[0] ?? " ")).length;
  return [`@@ -1,${String(count("- "))} +1,${String(count("+ "))} @@`, ...lines].join("\n");
}

/** Whether a command's output is a unified diff (git diff, git show) rather than plain text. */
export const isPatch = (text: string): boolean => /^(diff --git |@@ -\d)/mu.test(text);

/** Added and removed rows from the theme's own green and red, never SyTUI's focus-ring default. */
export const DIFF_CLASSES = {
  lineAdded: "bg-success-soft",
  markerAdded: "text-success font-bold",
  lineRemoved: "bg-danger-soft",
  markerRemoved: "text-danger font-bold",
} as const;

/** A panel's diff: no hunk row and no padding rows, so every row of its height is a changed or context line. */
const BARE_CLASSES = {
  ...DIFF_CLASSES,
  root: "flex flex-col w-full min-w-0 px-2",
  hunk: "hidden",
} as const;

/**
 * How an edit's change is drawn: SyTUI's diff view with the user's layout and context settings.
 * `bare` leaves out the hunk row and the padding rows, for a panel that names the file itself.
 */
export function DiffBody({
  diff,
  bare = false,
  mode,
  context,
}: {
  readonly diff: string;
  readonly bare?: boolean;
  /** Overrides the tool cards' layout and context settings, for a page with settings of its own. */
  readonly mode?: "unified" | "split";
  readonly context?: number;
}): ReactElement {
  const { config } = useEnvironment();
  return (
    <DiffView
      patch={asPatch(diff)}
      mode={mode ?? config.tools.diffMode}
      context={context ?? config.tools.diffContext}
      classes={bare ? BARE_CLASSES : DIFF_CLASSES}
    />
  );
}
