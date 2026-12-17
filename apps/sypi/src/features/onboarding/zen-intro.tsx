import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { Slot } from "../../slots/slot.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { useZenCols } from "./zen-parts.tsx";

/** The brand gem in plain characters: Zen is drawn in cells, so the welcome carries no picture. */
const GEM_ART = [
  "     /\\",
  "   /' | '\\",
  "  |\\  |  /|",
  "  | \\ | / |",
  "  |  \\|/  |",
  "   \\  |  /",
  "    '\\|/'",
];
/** The gem's columns: every row is padded to this so the block centres as one. */
const GEM_COLUMNS = 14;
/** Rows the welcome keeps for the header, gem, words, footer and gaps; the artwork takes the rest. */
const RESERVED_ROWS = 24;
/** Columns the artwork keeps clear of the step's width, in all. */
const ART_MARGIN = 8;
/** The fewest rows of artwork worth drawing. */
const MIN_ART_ROWS = 8;

const blank = <span> </span>;

/** Zen's welcome step: the gem, the title and words, and the summit in braille cells when the window has room. */
export function ZenIntro(): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const rows = useRenderContext().viewport.rows;
  const columns = useZenCols();
  const room = Math.max(0, rows - RESERVED_ROWS);
  const art = config.hero.art !== "none" && room >= MIN_ART_ROWS;
  return (
    <>
      {GEM_ART.map((line, index) => (
        <span key={index} className={`whitespace-pre text-center ${theme.typography.strong}`}>
          {line.padEnd(GEM_COLUMNS)}
        </span>
      ))}
      {blank}
      <span className={`text-center ${theme.typography.strong}`}>{text["welcomeTitle"] ?? ""}</span>
      <span className="text-center text-subtle">{text["welcomeBody"] ?? ""}</span>
      <span className="text-center text-subtle-low">{text["welcomeTime"] ?? ""}</span>
      {art && (
        <>
          {blank}
          <div
            className="flex flex-col shrink-0 self-center"
            style={{ height: `${room}rem`, width: `${columns - ART_MARGIN}ch` }}
          >
            <Slot id="hero" props={{ opacity: 1, cells: true }} />
          </div>
        </>
      )}
    </>
  );
}
