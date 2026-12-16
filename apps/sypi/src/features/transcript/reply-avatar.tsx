import type { ReactElement } from "react";
import { GemMark } from "../../shell/gem-mark.tsx";
import { useEnvironment } from "../../theme/context.tsx";

/** The reply's leading mark: the gem when configured, else the avatar glyph; muted on dim replies. */
export function ReplyAvatar({ glyph, dim }: { glyph: string; dim: boolean }): ReactElement {
  const { theme, config } = useEnvironment();
  if (config.chat.avatar === "gem")
    return (
      <div className={`shrink-0${dim ? " invisible" : ""}`}>
        <GemMark rows={1} />
      </div>
    );
  return (
    <span className={`shrink-0 ${theme.typography.chrome} ${dim ? "text-subtle" : "text-accent"}`}>
      {glyph}
    </span>
  );
}
