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

/** How an edit's change is drawn: SyTUI's diff view with the user's layout and context settings. */
export function DiffBody({ diff }: { readonly diff: string }): ReactElement {
  const { config } = useEnvironment();
  return (
    <DiffView
      patch={asPatch(diff)}
      mode={config.tools.diffMode}
      context={config.tools.diffContext}
    />
  );
}
