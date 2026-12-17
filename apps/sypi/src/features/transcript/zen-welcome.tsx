import type { ReactElement } from "react";
import { version } from "../../cli/version.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { shortPath } from "../projects/row.tsx";
import { useZenLanding } from "../../shell/zen-landing.tsx";
import type { HomeProps } from "./empty.tsx";

/** The empty session in the zen interface: name and version, model and workspace. The composer's placeholder carries the one key hint. */
export function ZenWelcome({ app, actions }: HomeProps): ReactElement {
  const { config } = useEnvironment();
  const landing = useZenLanding(app);
  const text = config.emptyState;
  const runtime = useStore(app, (s) => s.runtime);
  const model = runtime?.model;
  if (landing) return <></>;
  return (
    <div className="flex flex-col items-start w-full">
      <div className="flex flex-row gap-1">
        <span className="font-bold text-accent">SyPi</span>
        <span className="text-subtle">v{version()}</span>
      </div>
      {/* One text run: separate pieces measure narrower than they paint in pixel mode and clip the model name. Always the way to the model picker. */}
      <span
        data-testid={model === undefined ? "transcript-choose-model" : "transcript-model"}
        className="w-full truncate whitespace-pre text-ink"
        onClick={() => void actions.run("model.pick")}
      >
        {model === undefined
          ? text.chooseModel
          : `${fill(text.model, { model })}${runtime === undefined ? "" : ` · ${shortPath(runtime.workspace)}`}`}
      </span>
    </div>
  );
}
