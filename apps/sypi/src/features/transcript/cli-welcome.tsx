import { useState, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import { version } from "../../cli/version.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { shortPath } from "../projects/row.tsx";
import { useActionLabel } from "../tour/label.ts";
import { fillActions } from "../tour/model.ts";
import type { HomeProps } from "./empty.tsx";

const GLYPH: Record<string, readonly string[]> = {
  S: ["████", "█   ", "████", "   █", "████"],
  y: ["█  █", "█  █", " ███", "   █", "███ "],
  P: ["████", "█  █", "████", "█   ", "█   "],
  i: [" █ ", "   ", " █ ", " █ ", " █ "],
};
const TONES = {
  theme: ["text-accent", "text-accent", "text-info", "text-info", "text-info"],
  original: ["text-warning", "text-warning", "text-accent", "text-accent", "text-info"],
  mono: ["text-ink", "text-ink", "text-ink", "text-ink", "text-ink"],
} as const;
const WORD = ["S", "y", "P", "i"];
const LOGO_MIN_COLUMNS = 60;

/**
 * The empty session in the minimal interface: the block-letter logo (a name line under 60
 * columns), the version, a centred tip, then what the session says about itself (model and
 * workspace). The same `hero.tint`, tips and empty-state texts the other interfaces read.
 */
export function CliWelcome({ app, actions }: HomeProps): ReactElement {
  const { config } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const label = useActionLabel(actions);
  const runtime = useStore(app, (s) => s.runtime);
  const tips = config.tour.tips;
  const [tip] = useState(() => tips[Math.floor(Date.now() / 60_000) % Math.max(1, tips.length)]);
  const text = config.emptyState;
  const ascii = config.appearance.ascii;
  const tones = TONES[config.hero.tint];
  const model = runtime?.model;
  return (
    <div className="flex flex-col w-full">
      <div className="flex flex-col items-center w-full">
        {columns >= LOGO_MIN_COLUMNS ? (
          tones.map((tone, row) => (
            <span key={row} className={`whitespace-pre font-bold ${tone}`}>
              {WORD.map((c) => GLYPH[c]?.[row] ?? "")
                .join("  ")
                .replaceAll("█", ascii ? "#" : "█")}
            </span>
          ))
        ) : (
          <span className="font-bold text-accent">SyPi</span>
        )}
        <span className="text-subtle">v{version()}</span>
        {tip !== undefined && (
          <div className="flex flex-row flex-wrap justify-center gap-1 w-full pt-row-1 px-col-2 text-center italic text-subtle">
            <span className="font-bold text-accent">Tip:</span>
            <span>{fillActions(tip, label)}</span>
          </div>
        )}
      </div>
      <span
        data-testid={model === undefined ? "transcript-choose-model" : "transcript-model"}
        className="pt-row-1 px-col-1 truncate whitespace-pre text-subtle"
        onClick={() => void actions.run("model.pick")}
      >
        {model === undefined
          ? text.chooseModel
          : `${fill(text.model, { model })}${runtime === undefined ? "" : ` · ${shortPath(runtime.workspace)}`}`}
      </span>
    </div>
  );
}
