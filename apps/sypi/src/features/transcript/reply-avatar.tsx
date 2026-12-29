import type { ReactElement } from "react";
import { GemMark } from "../../shell/gem-mark.tsx";
import { useEnvironment } from "../../theme/context.tsx";

export function ReplyAvatar({ glyph, dim }: { glyph: string; dim: boolean }): ReactElement {
  const { theme, config } = useEnvironment();
  if (config.chat.avatar === "gem") {
    const hidden = dim ? " invisible" : "";
    return (
      <>
        {/* On cells the mark's box centres its glyph, one column right of the reply's text. */}
        {config.gem.mark !== "none" && (
          <span className={`shrink-0 pixel:hidden text-ink${hidden}`}>
            {config.gem.glyph || theme.icons.gem}
          </span>
        )}
        <div className={`shrink-0 cell:hidden${hidden}`}>
          <GemMark rows={1} />
        </div>
      </>
    );
  }
  return (
    <span className={`shrink-0 ${theme.typography.chrome} ${dim ? "text-subtle" : "text-primary"}`}>
      {glyph}
    </span>
  );
}
