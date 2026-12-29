import type { ReactElement } from "react";
import type { ExtensionResources } from "../../runtime/extensions.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { Row } from "../../ui/layout.tsx";

/** A package's reading: `undefined` when it is not running, `null` when nothing is being read at all. */
export type Usage = ExtensionResources | undefined | null;

/** MB below a gigabyte, GB above; the unit is always shown. */
function memoryText(bytes: number): string {
  const mb = bytes / 1_048_576;
  return mb < 1024 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`;
}

/** Memory and recent CPU of a running extension, flagged over the person's limits; "not running" when the runtime holds none. */
export function ResourceLine({ usage }: { readonly usage: Usage }): ReactElement | null {
  const labels = useEnvironment().config.extensions;
  if (usage === null) return null;
  if (usage === undefined) return <span className="text-subtle">{labels.notRunningLabel}</span>;
  const cpu = usage.cpuPermille === undefined ? undefined : Math.round(usage.cpuPermille / 10);
  const heavy =
    usage.memoryBytes > labels.heavyMemoryMb * 1_048_576 ||
    (cpu !== undefined && cpu > labels.heavyCpuPercent);
  return (
    <Row wrap>
      <Chip
        text={fill(usage.memoryScope === "js" ? labels.memoryJsLabel : labels.memoryLabel, {
          value: memoryText(usage.memoryBytes),
        })}
      />
      {cpu !== undefined && <Chip text={fill(labels.cpuLabel, { value: String(cpu) })} />}
      {heavy && <Chip tone="warning" text={labels.heavyLabel} />}
      {usage.holds?.map((reason, index) => (
        <Chip key={index} text={fill(labels.keptAwakeLabel, { reason })} />
      ))}
    </Row>
  );
}
