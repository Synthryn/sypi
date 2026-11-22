import type { ReactElement } from "react";
import type { SypiConfig } from "../../../config/schema.ts";
import { createStore, useStore } from "../../../state/store.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { stepValue } from "../model.ts";
import { PanelFrame, PanelRow } from "./frame.tsx";
import { ASCII, CONTRAST, DENSITY, startPreview, THEME } from "./preview.ts";
import type { Panel, PanelContext, PanelKey } from "./types.ts";

const ID = "themes";
const OPTIONS = [DENSITY, ASCII, CONTRAST] as const;

const STEPS: Readonly<Record<string, 1 | -1>> = { ArrowLeft: -1, ArrowRight: 1 };
const MOVES: Readonly<Record<string, 1 | -1>> = { ArrowUp: -1, ArrowDown: 1 };

/**
 * The theme picker with the appearance options. The theme under the cursor is drawn live (nothing
 * is staged until Enter); the options stage as they change and draw at once. Nothing touches the
 * composer, so its draft and caret stay as they are.
 */
export function createThemesPanel(ctx: PanelContext): { panel: Panel; dispose: () => void } {
  const { page } = ctx;
  const cursor = createStore(0);
  const hover = createStore<string | undefined>(undefined);
  const themes = ctx.catalog.themes;
  const total = themes.length + OPTIONS.length;

  const hovered = (index: number): string | undefined => themes[index]?.id;
  const moveTo = (index: number): void => {
    const next = (index + total) % total;
    cursor.set(next);
    hover.set(hovered(next));
  };
  const optionAt = (index: number): string | undefined => OPTIONS[index - themes.length];

  const choose = (index: number, direction: 1 | -1, enter: boolean): void => {
    const theme = themes[index];
    if (theme !== undefined) {
      if (enter && page.get(THEME) !== theme.id) page.set(THEME, theme.id);
      return;
    }
    const id = optionAt(index);
    const definition = page.definitions.find((d) => d.id === id);
    if (id === undefined || definition === undefined) return;
    const next = stepValue(definition, page.get(id), direction);
    if (next !== undefined) page.set(id, next);
  };

  // Leaving the editor (or the page) ends the hover preview.
  const stopHover = page.state.subscribe(() => {
    if (page.state.get().panel !== ID && hover.get() !== undefined) hover.set(undefined);
  });
  const stopPreview = startPreview(ctx, hover);

  function View(): ReactElement {
    const { config, theme } = useEnvironment();
    const editors = config.editors;
    useStore(page.state, (state) => state);
    const at = useStore(cursor, (index) => index);
    const chosen = String(page.get(THEME));
    const word = (on: boolean): string => (on ? editors.on : editors.off);
    const optionText = (id: string): [string, string] => {
      if (id === DENSITY) return [editors.densityLabel, String(page.get(DENSITY))];
      if (id === ASCII) return [editors.asciiLabel, word(page.get(ASCII) === true)];
      return [editors.contrastLabel, word(page.get(CONTRAST) === true)];
    };
    return (
      <PanelFrame title={editors.titleThemes} hint={editors.hintThemes}>
        {themes.map((entry, index) => (
          <PanelRow
            key={entry.id}
            selected={index === at}
            text={entry.name}
            note={[
              entry.scheme === "dark" ? editors.dark : editors.light,
              ...(entry.id === chosen ? [editors.staged] : []),
            ].join("  ")}
            onClick={() => {
              moveTo(index);
              choose(index, 1, true);
            }}
          />
        ))}
        <span className={`px-2 ${theme.typography.strong} text-accent`}>{editors.options}</span>
        {OPTIONS.map((id, offset) => {
          const index = themes.length + offset;
          const [label, value] = optionText(id);
          return (
            <PanelRow
              key={id}
              selected={index === at}
              text={label}
              note={value}
              onClick={() => {
                moveTo(index);
                choose(index, 1, true);
              }}
            />
          );
        })}
      </PanelFrame>
    );
  }

  const panel: Panel = {
    id: ID,
    tab: "Appearance",
    title: (config: SypiConfig) => config.editors.titleThemes,
    chord: (config: SypiConfig) => config.editors.keyThemes,
    enter() {
      const at = themes.findIndex((theme) => theme.id === String(page.get(THEME)));
      moveTo(Math.max(0, at));
    },
    key(event: PanelKey) {
      if (event.modifiers.length > 0) return false;
      const move = MOVES[event.key];
      if (move !== undefined) {
        moveTo(cursor.get() + move);
        return true;
      }
      const step = STEPS[event.key];
      if (step !== undefined) {
        choose(cursor.get(), step, false);
        return true;
      }
      if (event.key !== "Enter") return false;
      choose(cursor.get(), 1, true);
      return true;
    },
    View,
  };
  return {
    panel,
    dispose() {
      stopHover();
      stopPreview();
    },
  };
}
