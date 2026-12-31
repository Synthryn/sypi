import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Badge, Notice, StatusDot, gap, gapY } from "../../ui/index.ts";
import { describeCapabilities, type CapabilityInfo } from "./capabilities.ts";

export function CapabilityList({
  capabilities,
  added = [],
  emptyText,
  compact = false,
  testId,
}: {
  readonly capabilities: readonly string[] | readonly CapabilityInfo[];
  /** Ids marked as new: an update asks for them and the installed version did not have them. */
  readonly added?: readonly string[];
  /** Shown only when the manifest asks for nothing; defaults to the configured wording. */
  readonly emptyText?: string;
  readonly compact?: boolean;
  readonly testId?: string;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const items: readonly CapabilityInfo[] =
    capabilities.length === 0
      ? []
      : typeof capabilities[0] === "string"
        ? describeCapabilities(capabilities as readonly string[], config.extensions)
        : (capabilities as readonly CapabilityInfo[]);

  if (items.length === 0) {
    return <Notice tone="success">{emptyText ?? config.extensions.noPermissionsLabel}</Notice>;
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
              {added.includes(item.id) && (
                <Badge tone="warning">{config.extensions.newPermissionLabel}</Badge>
              )}
              {item.care && <Badge tone="warning">{item.known ? "Needs care" : "Unknown"}</Badge>}
            </div>
            {!compact && <span className="text-subtle break-words">{item.detail}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}
