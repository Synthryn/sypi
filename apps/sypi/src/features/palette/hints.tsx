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
  /** The spotlight palette's footer: a strip of its own fill with wider gaps. */
  quiet?: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      className={`${quiet ? "-mt-1" : "-mb-row-1"} -mx-col-3 flex flex-row flex-wrap items-center ${quiet ? "bg-raised px-col-1" : "px-col-3"} gap-x-col-1 min-h-[1rem] border-t border-hair ${theme.typography.footnote}`}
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
