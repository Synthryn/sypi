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

/** How an edit's change is drawn: SyTUI's diff view with the user's layout and context settings. */
export function DiffBody({ diff }: { readonly diff: string }): ReactElement {
  const { config } = useEnvironment();
  return (
    <DiffView
      patch={asPatch(diff)}
      mode={config.tools.diffMode}
      context={config.tools.diffContext}
      classes={DIFF_CLASSES}
    />
  );
}
