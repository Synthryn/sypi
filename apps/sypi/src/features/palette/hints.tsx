import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";

/** The palette's footer hint row; `{scopes}` expands to one item per scope word. */
export function PaletteHints({
  hints,
  scopes,
  quiet = false,
}: {
  hints: string;
  scopes: readonly string[];
  /** The spotlight palette's footer: right under the list, its rule full width. */
  quiet?: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      className={`${quiet ? "-mt-1 px-col-2" : "-mb-row-1 px-col-3"} -mx-col-3 flex flex-row flex-wrap items-center gap-x-col-1 min-h-[1rem] border-t border-hair ${theme.typography.footnote}`}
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
