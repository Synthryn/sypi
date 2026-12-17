import { useState, type ReactElement } from "react";
import { wrapRows } from "../page-shell.tsx";
import { useRenderContext } from "sytui";
import { version } from "../../cli/version.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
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
const TIP_WIDTH = 76;

/**
 * The empty session in the minimal interface: the block-letter logo (a name line under 60
 * columns), the version, a centred tip, then a prompt to choose a model while none is set. The same `hero.tint`, tips and empty-state texts the other interfaces read.
 */
export function CliWelcome({
  app,
  actions,
  notices,
}: Omit<HomeProps, "client"> & {
  /** System lines under the tip (first-run setup); given, they stand in for the choose-model prompt. */
  readonly notices?: readonly string[];
}): ReactElement {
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
  const tipRows =
    tip === undefined ? [] : wrapRows(fillActions(tip, label), Math.min(columns - 4, TIP_WIDTH));
  const connected = useStore(app, (s) => s.mcpConnected) ?? [];
  const lines = notices ?? connected.map((name) => `Connected to MCP server: ${name}.`);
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
        {tipRows.length > 0 && (
          <div className="flex flex-col items-center w-full pt-row-1 pb-row-1 italic text-subtle">
            {tipRows.map((row, index) => (
              <div key={index} className="flex flex-row justify-center gap-1">
                {index === 0 && <span className="font-bold text-accent">Tip:</span>}
                <span>{row}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      {lines.length > 0 && (
        <div className="flex flex-col w-full pb-row-1">
          {lines.map((line) => (
            <span key={line} className="px-col-2 text-subtle break-words">
              {line}
            </span>
          ))}
        </div>
      )}
      {notices === undefined && model === undefined && (
        <span
          data-testid="transcript-choose-model"
          className="py-row-1 px-col-2 truncate whitespace-pre text-subtle"
          onClick={() => void actions.run("model.pick")}
        >
          {text.chooseModel}
        </span>
      )}
    </div>
  );
}
