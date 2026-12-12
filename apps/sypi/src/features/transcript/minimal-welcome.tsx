import type { ReactElement } from "react";
import { version } from "../../cli/version.ts";
import { FULL_ONLY_ACTIONS } from "../../shell/full-only.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { parseHints } from "../key-hints.tsx";
import { useActionLabel } from "../tour/label.ts";
import { fillActions } from "../tour/model.ts";
import { shortPath } from "../projects/row.tsx";
import type { HomeProps } from "./empty.tsx";

/** The empty session in the minimal interface: name and version, model and workspace, one hint line. */
export function MinimalWelcome({ app, actions }: HomeProps): ReactElement {
  const { config } = useEnvironment();
  const label = useActionLabel(actions);
  const text = config.emptyState;
  const runtime = useStore(app, (s) => s.runtime);
  const model = runtime?.model;
  // The palette stays on its keys; the welcome does not advertise it, nor what only Full answers (the sidebar).
  const paletteKeys = actions.get("palette.open")?.keys ?? [];
  const hint = parseHints(text.hints)
    .filter(
      ([key]) =>
        key !== "{palette.open}" &&
        !paletteKeys.includes(key) &&
        !FULL_ONLY_ACTIONS.some((id) => key === `{${id}}`),
    )
    .map(([key, meaning]) => fillActions(`${key} ${meaning}`.trim(), label))
    .join(" · ");
  return (
    <div className="flex flex-col items-start w-full">
      <div className="flex flex-row gap-1">
        <span className="font-bold text-accent">SyPi</span>
        <span className="text-subtle">v{version()}</span>
      </div>
      <div className="flex flex-row gap-1">
        {/* Always the way to the model picker, chosen or not. */}
        <button
          data-testid={model === undefined ? "transcript-choose-model" : "transcript-model"}
          className="text-ink"
          onClick={() => void actions.run("model.pick")}
        >
          {model === undefined ? text.chooseModel : fill(text.model, { model })}
        </button>
        {runtime !== undefined && (
          <span className="text-subtle">· {shortPath(runtime.workspace)}</span>
        )}
      </div>
      {hint !== "" && <span className="text-subtle">{hint}</span>}
    </div>
  );
}
