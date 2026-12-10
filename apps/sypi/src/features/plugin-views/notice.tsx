import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Rounded } from "../../ui/rounded.tsx";
import { PluginBody } from "../tool-cards/plugin-body.tsx";

const NOTICE = {
  info: { icon: "info", look: "text-info" },
  warning: { icon: "warning", look: "text-warning" },
  error: { icon: "danger", look: "text-danger" },
} as const;

/** A package's notice as an overlay-tone card: an icon for how serious it is, the words, then who sent it. */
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
  const compact = config.density === "compact";
  return (
    <Rounded
      fill="bg-overlay"
      radius={compact ? "" : "rounded-card"}
      pad={compact ? "px-2 py-0" : "px-4 py-row-1"}
      cellPad={compact ? "px-0" : "px-2"}
      className="flex flex-row gap-2"
    >
      <Icon name={icon} className={look} />
      <div className="flex flex-col flex-1 min-w-0">
        <PluginBody output={text} />
        <span className={theme.typography.footnote}>{maker}</span>
      </div>
    </Rounded>
  );
}
