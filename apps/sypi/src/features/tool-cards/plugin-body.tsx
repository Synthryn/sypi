import { useState, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { usePrinted } from "../../shell/graphics.tsx";
import { Button } from "../../ui/button.tsx";
import { LongText } from "../../ui/long-text-view.tsx";
import { linesOf } from "./model.ts";
import { pluginText } from "./plugin-text.ts";
import { PrintedMore } from "./rows.tsx";

/** A button that shows a package's limits and guidance in words; nothing when it said none. */
export function PluginDetails({ details }: { readonly details: string }): ReactElement | null {
  const { config, theme } = useEnvironment();
  const [shown, setShown] = useState(false);
  if (details === "" || config.tools.pluginDetails === "") return null;
  const ascii = config.appearance.ascii;
  const openGlyph = ascii && config.tools.openGlyph === "\u25be" ? "v" : config.tools.openGlyph;
  const closedGlyph =
    ascii && config.tools.closedGlyph === "\u25b8" ? ">" : config.tools.closedGlyph;
  return (
    <div className="flex flex-col">
      <button
        data-testid={"tool-plugin-details"}
        className={`self-start text-primary ${theme.typography.chrome}`}
        onClick={() => setShown(!shown)}
      >
        {shown ? openGlyph : closedGlyph} {config.tools.pluginDetails}
      </button>
      {shown && <LongText className="text-subtle break-words" text={details} />}
    </div>
  );
}

/** A package's text in plain words; long outputs collapse behind a Show more toggle. */
export function PluginBody({
  output,
  prefix = "",
}: {
  readonly output: string;
  /** Put before the text, e.g. a notice's severity. */
  readonly prefix?: string;
}): ReactElement {
  const { config } = useEnvironment();
  const t = config.tools;
  const [expanded, setExpanded] = useState(false);
  const printed = usePrinted() !== undefined;
  const { text, details } = pluginText(output, t);
  const full = prefix + text;
  const lines = linesOf(full);
  const limit = Math.min(t.bodyRows, 8);
  const hidden = Math.max(0, lines.length - limit);
  const shown = expanded || hidden === 0 ? full : lines.slice(0, limit).join("\n");
  return (
    <div className="flex flex-col">
      <LongText className="text-ink break-words" text={shown} />
      {printed && <PrintedMore hidden={hidden} />}
      {!printed && hidden > 0 && (
        <Button
          label={expanded ? t.lessLabel : t.moreLabel.replace("{n}", String(hidden))}
          variant="quiet"
          size="compact"
          iconOnly={false}
          className="self-start text-primary"
          onPress={() => setExpanded((was) => !was)}
        />
      )}
      <PluginDetails details={details} />
    </div>
  );
}
