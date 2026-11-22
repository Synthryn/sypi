import { useMemo, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import { codeBlocks } from "./code-blocks.ts";

/** One button per closed fenced block copying exactly its code; an empty label setting hides them. */
export function CopyCodeBlocks({ text }: { readonly text: string }): ReactElement | null {
  const { config, theme } = useEnvironment();
  const copy = useCopy();
  const blocks = useMemo(() => codeBlocks(text), [text]);
  const label = config.copy.code;
  if (label === "" || blocks.length === 0) return null;
  return (
    <div className="flex flex-row flex-wrap gap-2">
      {blocks.map((block, index) => (
        <button
          // Blocks have no identity but their position in the text.
          key={index}
          className={`${theme.typography.chrome} text-accent`}
          onClick={() => copy(block.code)}
        >
          {label
            .replace("{n}", String(index + 1))
            .replace("{language}", block.language)
            .replace(/\s+/gu, " ")
            .trim()}
        </button>
      ))}
    </div>
  );
}
