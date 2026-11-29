import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Icon } from "../../ui/icon.tsx";
import { PluginBody } from "../tool-cards/plugin-body.tsx";

const NOTICE = {
  info: { icon: "info", look: "bg-info-soft" },
  warning: { icon: "warning", look: "bg-warning-soft" },
  error: { icon: "danger", look: "bg-danger-soft" },
} as const;

/** A package's notice as a tinted card: an icon for how serious it is, the words, then who sent it. */
export function NoticeCard({
  severity,
  maker,
  text,
}: {
  readonly severity: keyof typeof NOTICE;
  readonly maker: string;
  readonly text: string;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { icon, look } = NOTICE[severity];
  const pad = config.density === "compact" ? "px-2 py-0" : "px-4 py-[16px]";
  return (
    <div className={`flex flex-row gap-2 ${look} ${theme.radius.card} ${pad}`}>
      <Icon name={icon} className="text-ink" />
      <div className="flex flex-col flex-1 min-w-0">
        <PluginBody output={text} />
        <span className={theme.typography.footnote}>{maker}</span>
      </div>
    </div>
  );
}
