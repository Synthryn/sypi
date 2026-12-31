import { memo, useState, type ReactElement } from "react";
import { DiffView, useRenderContext, type DirectLayoutEvent } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { codeColumns, ellipsize, splitOverlong } from "./diff-fit.ts";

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

/** A card's diff: full-width changed rows straight on the card, their text inset, no boxed panel, no hunk row. */
const FLAT_CLASSES = {
  ...DIFF_CLASSES,
  root: "flex flex-col w-full min-w-0",
  line: "flex flex-row px-2",
  hunk: "hidden",
} as const;

/** A language SyTUI does not know draws plain text: diff rows keep the foreground colour on the tinted fills. */
const PLAIN = "plain";

/** Narrowest view that keeps the split layout; narrower draws one column. */
const SPLIT_MIN = 80;

/**
 * Long code lines wrap at a space, or at any column when a word is wider than the view. A line may
 * come in several pieces (its changed words), so they flow as one text.
 */
const WRAPPED = {
  code: "flex-1 min-w-0 whitespace-pre-wrap break-words",
} as const;

/**
 * How an edit's change is drawn: SyTUI's diff view with the user's layout and context settings.
 * `bare` leaves out the hunk row and the padding rows, for a panel that names the file itself.
 * A line wider than the view ends in an ellipsis, or wraps (`diff.longLines`); the width is the
 * view's own, measured, so the ellipsis is the last cell and never a hard clip. Every row is built
 * anew when it is drawn, so an unchanged diff is not drawn again with the card around it.
 */
export const DiffBody = memo(function DiffBody({
  diff,
  bare = false,
  flat = false,
  mode,
  context,
  whole = false,
}: {
  readonly diff: string;
  readonly bare?: boolean;
  /** The card's own diff: no panel, no line numbers, rows edge to edge. */
  readonly flat?: boolean;
  /** Overrides the tool cards' layout and context settings, for a page with settings of its own. */
  readonly mode?: "unified" | "split";
  readonly context?: number;
  /** Nothing is cut or folded, whatever the settings say: long lines wrap and every row is drawn (a change a person allows). */
  readonly whole?: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const { viewport } = useRenderContext();
  const [measured, setMeasured] = useState<number>();
  const width = measured ?? viewport.columns;
  const layout = mode ?? config.tools.diffMode;
  const wrap = whole || config.diff.longLines === "wrap";
  const classes = {
    ...(flat ? FLAT_CLASSES : bare ? BARE_CLASSES : DIFF_CLASSES),
    ...(wrap ? WRAPPED : {}),
  };
  const patch = wrap ? splitOverlong(asPatch(diff)) : asPatch(diff);
  const shown = wrap
    ? patch
    : ellipsize(patch, codeColumns(width, layout === "split" && width >= SPLIT_MIN, patch));
  return (
    <div
      className="flex flex-col w-full min-w-0"
      onLayoutChange={(event: DirectLayoutEvent) => setMeasured(event.contentRect.width)}
    >
      <DiffView
        patch={shown}
        mode={layout}
        context={whole ? Number.MAX_SAFE_INTEGER : (context ?? config.tools.diffContext)}
        // SyTUI stops after 500 rows by itself.
        {...(whole ? { maxRows: Number.MAX_SAFE_INTEGER } : {})}
        classes={classes}
        // The newer SyTUI clips a code line unless asked to wrap; the published one has no such prop.
        {...(wrap ? ({ wrap } as object) : {})}
        language={PLAIN}
        lineNumbers={!flat}
        fileHeaders={!flat}
        splitMinWidth={SPLIT_MIN}
      />
    </div>
  );
});
