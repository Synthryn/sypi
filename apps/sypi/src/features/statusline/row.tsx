import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Gap } from "./gap.tsx";
import type { Part, StatusParts } from "./parts.ts";
import { contextGaugeTone } from "../../ui/chat.tsx";
import { ProgressBar } from "../../ui/spinner.tsx";
import { TONE_TEXT } from "../../ui/tone.ts";
import { METER_CELLS } from "./layout.ts";
import { FILL, TEXT } from "./tones.ts";

const own = (part: Part): { color?: string; backgroundColor?: string } => ({
  ...(part.color === undefined ? {} : { color: part.color }),
  ...(part.fill === undefined ? {} : { backgroundColor: part.fill }),
});

const look = (part: Part): { className: string; style: { color?: string } } => ({
  // A meter is a box, so its wrapper cannot be a text container.
  className: `${part.meter === undefined ? "truncate " : ""}whitespace-pre ${part.tone === undefined ? "" : TEXT[part.tone]}`,
  style: own(part),
});

/** A segment's text, with the meter or the pill the minimal bar gives the context and the model. */
function Body({ part }: { readonly part: Part }): ReactElement {
  if (part.pill === true)
    return (
      <span className="bg-accent text-on-accent font-bold whitespace-pre">{` ${part.text} `}</span>
    );
  if (part.meter === undefined) return <>{part.text}</>;
  const tone = contextGaugeTone(part.meter);
  return (
    <div className="flex flex-row items-center">
      <ProgressBar
        value={part.meter}
        size="sm"
        width={METER_CELLS}
        tone={tone === "muted" ? "accent" : tone}
        label="Context window"
      />
      <span
        className={`whitespace-pre ${tone === "muted" ? "text-ink" : TONE_TEXT[tone]}`}
      >{` ${part.text}`}</span>
    </div>
  );
}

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
      (part) =>
        part.tone !== undefined ||
        part.color !== undefined ||
        part.fill !== undefined ||
        part.meter !== undefined ||
        part.pill === true,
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
          <div {...look(part)}>
            <Body part={part} />
          </div>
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
