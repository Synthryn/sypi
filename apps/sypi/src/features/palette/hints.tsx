import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";

/** The palette's footer hint row; `{scopes}` expands to one item per scope word. */
export function PaletteHints({
  hints,
  scopes,
}: {
  hints: string;
  scopes: readonly string[];
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      className={`-mb-row-1 -mx-col-3 flex flex-row flex-wrap items-center gap-x-col-1 px-col-3 min-h-[2rem] border-t border-hair bg-mist ${theme.typography.footnote}`}
    >
      {hints
        .split(/(\{scopes\})/u)
        .flatMap((part, index) =>
          part === "{scopes}"
            ? scopes.map((word) => <span key={word}>{word}</span>)
            : part.trim() === ""
              ? []
              : [<span key={`t${index}`}>{part.trim()}</span>],
        )}
    </div>
  );
}
