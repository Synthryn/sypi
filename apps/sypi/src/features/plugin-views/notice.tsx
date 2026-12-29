import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Icon } from "../../ui/icon.tsx";
import { Card } from "../../ui/surfaces.tsx";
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
  return (
    <Card fill="bg-overlay" compact={config.density === "compact"}>
      <div className="flex flex-row gap-col-2">
        <Icon name={icon} className={look} />
        <div className="flex flex-col flex-1 min-w-0">
          <PluginBody output={text} />
          <span className={theme.typography.footnote}>{maker}</span>
        </div>
      </div>
    </Card>
  );
}
