import type { ReactElement } from "react";
import { version } from "../../cli/version.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { parseHints } from "../key-hints.tsx";
import type { HomeProps } from "./empty.tsx";

/** The empty session in the minimal interface: name and version, model and workspace, one hint line. */
export function MinimalWelcome({ app, actions }: HomeProps): ReactElement {
  const { config } = useEnvironment();
  const text = config.emptyState;
  const runtime = useStore(app, (s) => s.runtime);
  const model = runtime?.model;
  const hint = parseHints(text.hints)
    .map(([key, meaning]) => `${key} ${meaning}`.trim())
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
        {runtime !== undefined && <span className="text-subtle">· {runtime.workspace}</span>}
      </div>
      {hint !== "" && <span className="text-subtle">{hint}</span>}
    </div>
  );
}
