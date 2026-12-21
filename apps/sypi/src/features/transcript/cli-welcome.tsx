import { useState, type ReactElement } from "react";
import { Slot } from "../../slots/slot.tsx";
import { wrapRows } from "../page-shell.tsx";
import { useRenderContext } from "sytui";
import { version } from "../../../../../packages/runtime/src/package-version.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useActionLabel } from "../tour/label.ts";
import { fillActions, tipIndex } from "../tour/model.ts";
import type { HomeProps } from "./empty.tsx";

const TIP_WIDTH = 76;
/** Rows the window keeps free for what sits under the artwork: the version, tip, notices, status line, prompt and the setup questions. */
const ART_RESERVE = 24;

/**
 * The empty session in the minimal interface: the hero artwork the other interfaces draw, the version, a centred tip, then a prompt to choose a model while none is set. The same `hero.tint`, tips and empty-state texts the other interfaces read.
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
  const { columns, rows } = useRenderContext().viewport;
  const label = useActionLabel(actions);
  const runtime = useStore(app, (s) => s.runtime);
  const { tips, tipsEnabled, tipMode, text: tourText } = config.tour;
  const [seed] = useState(Math.random);
  const tip = tipsEnabled ? tips[tipIndex(tipMode, tips.length, Date.now(), seed)] : undefined;
  const tipLabel = tourText["tipLabel"] ?? "";
  const text = config.emptyState;
  const artRows = Math.max(0, Math.min(config.hero.maxRows, rows - ART_RESERVE));
  const art = config.hero.art !== "none" && artRows >= config.hero.minRows;
  const model = runtime?.model;
  const tipRows =
    tip === undefined ? [] : wrapRows(fillActions(tip, label), Math.min(columns - 4, TIP_WIDTH));
  const connected = useStore(app, (s) => s.mcpConnected) ?? [];
  const lines = notices ?? connected.map((name) => `Connected to MCP server: ${name}.`);
  return (
    <div className="flex flex-col w-full">
      <div className="flex flex-col items-center w-full">
        {art ? (
          <>
            <div className="flex flex-col w-full" style={{ height: `${artRows}rem` }}>
              <Slot id="hero" props={{ opacity: 1, cells: true }} />
            </div>
            <span className="text-subtle">v{version()}</span>
          </>
        ) : (
          <span className="font-bold text-accent">
            {config.transcript.assistantLabel} v{version()}
          </span>
        )}
        {tipRows.length > 0 && (
          <div className="flex flex-col items-center w-full pt-row-1 pb-row-1 italic text-subtle">
            {tipRows.map((row, index) => (
              <div key={index} className="flex flex-row justify-center gap-1">
                {index === 0 && tipLabel !== "" && (
                  <span className="font-bold text-accent">{tipLabel}:</span>
                )}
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
