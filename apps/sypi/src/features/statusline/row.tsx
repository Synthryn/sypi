import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Gap } from "./gap.tsx";
import type { Part, StatusParts } from "./parts.ts";
import { FILL, TEXT } from "./tones.ts";

const own = (part: Part): { color?: string; backgroundColor?: string } => ({
  ...(part.color === undefined ? {} : { color: part.color }),
  ...(part.fill === undefined ? {} : { backgroundColor: part.fill }),
});

const look = (part: Part): { className: string; style: { color?: string } } => ({
  className: `truncate whitespace-pre ${part.tone === undefined ? "" : TEXT[part.tone]}`,
  style: own(part),
});

/** A group of segments joined by `separator`, or as chips when `statusline.chips` is on. */
function Group({
  parts,
  separator,
  chips,
}: {
  readonly parts: readonly Part[];
  readonly separator: string;
  readonly chips: boolean;
}): ReactElement | null {
  if (parts.length === 0) return null;
  if (chips)
    return (
      <div className="flex flex-row items-center gap-1 min-w-0">
        {parts.map((part) => (
          <div
            key={part.id}
            className={`${FILL[part.tone ?? "neutral"]} px-chip-x rounded-chip truncate whitespace-pre`}
            style={own(part)}
          >
            {part.text}
          </div>
        ))}
      </div>
    );
  if (
    !parts.some(
      (part) => part.tone !== undefined || part.color !== undefined || part.fill !== undefined,
    )
  )
    return (
      <span className="truncate whitespace-pre">{parts.map((p) => p.text).join(separator)}</span>
    );
  return (
    <div className="flex flex-row min-w-0">
      {parts.map((part, at) => (
        <div key={part.id} className="flex flex-row min-w-0">
          {/* The separator keeps the row's own colour; only the segment takes its tone. */}
          {at > 0 && <span className="whitespace-pre">{separator}</span>}
          <span {...look(part)}>{part.text}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * The one-row statusline of the zen and minimal interfaces: the left group, the gap, then the
 * centre and right groups at the right edge. Colours are the theme's; `statusline.transparent`
 * and `foreground` apply as they do on the Full bar.
 */
export function StatusRow({
  parts,
  className = "",
}: {
  readonly parts: StatusParts;
  readonly className?: string;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const sc = config.statusline;
  const { chips } = sc;
  return (
    <div
      className={`flex flex-row items-center ${sc.transparent ? "" : "bg-raised"} ${theme.typography.chrome} text-subtle ${className}`}
      style={sc.foreground === "" ? {} : { color: sc.foreground }}
    >
      <Group parts={parts.left} separator={parts.separator} chips={chips} />
      <Gap gap={parts.gap} />
      <Group parts={parts.center} separator={parts.separator} chips={chips} />
      {parts.center.length > 0 && parts.right.length > 0 && (
        <span className="whitespace-pre">{parts.separator}</span>
      )}
      <Group parts={parts.right} separator={parts.separator} chips={chips} />
    </div>
  );
}
