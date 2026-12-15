import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Badge, Notice, StatusDot, gap, gapY } from "../../ui/index.ts";
import { describeCapabilities, type CapabilityInfo } from "./capabilities.ts";

/**
 * Renders plugin capabilities in plain language with a `Needs care` badge on sensitive permissions.
 * Never outputs raw dot-notation capability identifiers.
 */
export function CapabilityList({
  capabilities,
  emptyText = "Asks for no extra permissions.",
  compact = false,
  testId,
}: {
  readonly capabilities: readonly string[] | readonly CapabilityInfo[];
  readonly emptyText?: string;
  readonly compact?: boolean;
  readonly testId?: string;
}): ReactElement {
  const { theme } = useEnvironment();
  const items: readonly CapabilityInfo[] =
    capabilities.length === 0
      ? []
      : typeof capabilities[0] === "string"
        ? describeCapabilities(capabilities as readonly string[])
        : (capabilities as readonly CapabilityInfo[]);

  if (items.length === 0) {
    return <Notice tone="success">{emptyText}</Notice>;
  }

  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col ${gapY(compact ? 0 : 1)}`}
    >
      {items.map((item) => (
        <div key={item.id} className={`flex flex-row items-start ${gap(1)}`}>
          <StatusDot tone={item.care ? "warning" : "muted"} />
          <div className="flex flex-col flex-1 min-w-0">
            <div className={`flex flex-row flex-wrap items-center ${gap(1)}`}>
              <span className={`${theme.typography.strong} text-ink break-words`}>
                {item.title}
              </span>
              {item.care && <Badge tone="warning">Needs care</Badge>}
            </div>
            {!compact && <span className="text-subtle break-words">{item.detail}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}
