import { LongCode } from "../../ui/long-text-view.tsx";
import { useState, type ReactElement } from "react";
import { PRESSED_ON_CARD } from "../../ui/surfaces.tsx";
import { useEnvironment } from "../../theme/context.tsx";

/**
 * A call's raw arguments (and the tool's own id) behind a button, for a card whose typed result
 * already says what was asked. Without a typed result the arguments are the card's content and show.
 */
export function Arguments({
  json,
  rawId,
  hidden,
}: {
  /** The arguments as indented JSON; empty when the call had none. */
  readonly json: string;
  /** The tool's own id, shown when the card carries a nicer title. */
  readonly rawId: string;
  readonly hidden: boolean;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const [shown, setShown] = useState(false);
  const t = config.tools;
  if (json === "" && rawId === "") return null;
  // Without a button there would be no way to the arguments, so they show.
  const folded = hidden && t.argumentsShow !== "";
  const open = !folded || shown;
  return (
    <div className="flex flex-col">
      {folded && (
        <button
          data-testid={"tool-arguments-toggle"}
          className={`self-start text-primary ${PRESSED_ON_CARD} ${theme.typography.chrome}`}
          onClick={() => setShown(!shown)}
        >
          {open ? t.openGlyph : t.closedGlyph} {open ? t.argumentsHide : t.argumentsShow}
        </button>
      )}
      {open && rawId !== "" && (
        <span className={`text-subtle ${theme.typography.mono}`}>{rawId}</span>
      )}
      {open && json !== "" && <LongCode code={json} language="json" />}
    </div>
  );
}
