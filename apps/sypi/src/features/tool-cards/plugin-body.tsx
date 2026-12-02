import { useState, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { pluginText } from "./plugin-text.ts";

/** A button that shows a package's limits and guidance in words; nothing when it said none. */
export function PluginDetails({ details }: { readonly details: string }): ReactElement | null {
  const { config, theme } = useEnvironment();
  const [shown, setShown] = useState(false);
  if (details === "" || config.tools.pluginDetails === "") return null;
  return (
    <div className="flex flex-col">
      <button
        data-testid={"tool-plugin-details"}
        className={`self-start text-accent ${theme.typography.chrome}`}
        onClick={() => setShown(!shown)}
      >
        {shown ? config.tools.openGlyph : config.tools.closedGlyph} {config.tools.pluginDetails}
      </button>
      {shown && <span className="text-subtle break-words">{details}</span>}
    </div>
  );
}

/** A package's text in plain words; its limits and guidance sit behind the details button. */
export function PluginBody({
  output,
  prefix = "",
}: {
  readonly output: string;
  /** Put before the text, e.g. a notice's severity. */
  readonly prefix?: string;
}): ReactElement {
  const { config } = useEnvironment();
  const { text, details } = pluginText(output, config.tools);
  return (
    <div className="flex flex-col">
      <span className="text-ink break-words">{prefix + text}</span>
      <PluginDetails details={details} />
    </div>
  );
}
