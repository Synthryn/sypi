import type { ReactElement, ReactNode } from "react";
import type { SypiConfig } from "../../../config/schema.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { formatChord } from "../../../actions/chord-text.ts";
import { useMetrics } from "../../../ui/metrics.ts";
import { px } from "../../../ui/space.ts";
import { keyHints } from "../../hint-keys.ts";
import { HintLine } from "../../hint-line.tsx";

/** `hints` led by the save chord, so every page that stages changes says how to keep them. */
function withSave(text: string, config: SypiConfig): string {
  const { keySave, keyReset, save } = config.settingsUi;
  const hints = keyHints(text, { ...config.editors, keyReset });
  if (hints === "" || keySave === "") return hints;
  return `${formatChord(keySave)} ${save.toLowerCase()}  ${hints}`;
}

/** Title, body and key hints shared by the editor panels. */
export function PanelFrame({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint: string;
  readonly children: ReactNode;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { page } = useMetrics();
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <span className={`${px(page)} ${theme.typography.headline} text-ink`}>{title}</span>
      <div className={`flex flex-col flex-1 min-h-0 ${px(page)}`}>{children}</div>
      {hint !== "" && (
        <div className={`flex flex-col ${px(page)}`}>
          <HintLine hints={withSave(hint, config)} align="text-left" />
        </div>
      )}
    </div>
  );
}
