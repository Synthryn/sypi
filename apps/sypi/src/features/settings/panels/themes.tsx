import { useContext, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { SypiConfig } from "../../../config/schema.ts";
import { arrives } from "../../../actions/hint-keys.ts";
import { useStore } from "../../../state/store.ts";
import { fill } from "../../../text/template.ts";
import { formatChord } from "../../../actions/chord-text.ts";
import { useTerminal } from "../../../ui/shortcut.ts";
import { createStore } from "../../../state/create-store.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { builtinThemes } from "../../../theme/themes/builtin.ts";
import { TERMINAL_THEME_ID } from "../../../theme/terminal.ts";
import type { Theme } from "../../../theme/tokens.ts";
import { Button } from "../../../ui/button.tsx";
import { useMetrics } from "../../../ui/metrics.ts";
import { THEME_STUDIO_OPEN } from "../../themes/index.tsx";
import { terminalReports } from "../../theme-scheme/terminal-bridge.tsx";
import { stepValue } from "../model.ts";
import { pressed } from "./chords.ts";
import { ListRow } from "../../../ui/list.tsx";
import { Refocus } from "../../../ui/page-focus.ts";
import { gap, px } from "../../../ui/space.ts";
import { testIdKey } from "../../../ui/test-id.ts";
import { PanelFrame } from "./frame.tsx";
import { ASCII, CONTRAST, DENSITY, startPreview, THEME } from "./preview.ts";
import type { Panel, PanelContext, PanelKey } from "./types.ts";
import { ThemeSwatches } from "./visual-previews.tsx";

const ID = "themes";
const OPTIONS = [DENSITY, ASCII, CONTRAST] as const;
/** Rows around the list on a wide window, a short one and a phone: the page's title and search, tabs, the panel title, the hint, the edit buttons and the page's buttons. */
const CHROME_ROWS = { wide: 15, short: 12, narrow: 24 } as const;

const STEPS: Readonly<Record<string, 1 | -1>> = { ArrowLeft: -1, ArrowRight: 1 };
const MOVES: Readonly<Record<string, 1 | -1>> = { ArrowUp: -1, ArrowDown: 1 };

type Line =
  | { readonly kind: "head"; readonly text: string }
  | { readonly kind: "item"; readonly index: number };

/**
 * The theme under the cursor is drawn live and nothing is staged until Enter; the appearance
 * options stage and draw as they change. Nothing here touches the composer's draft.
 */
export function createThemesPanel(ctx: PanelContext): { panel: Panel; dispose: () => void } {
  const { page } = ctx;
  const cursor = createStore(0);
  const hover = createStore<string | undefined>(undefined);
  const shipped = new Set(builtinThemes().map((spec) => spec.id));
  const query = (): string => page.state.get().query.trim().toLowerCase();

  const listed = (): Theme[] => {
    const q = query();
    const found = ctx.catalog.themes.filter(
      (theme) => q === "" || `${theme.name} ${theme.id}`.toLowerCase().includes(q),
    );
    return [
      ...found.filter((t) => t.scheme === "dark"),
      ...found.filter((t) => t.scheme === "light"),
    ];
  };
  const optionIds = (): readonly string[] => (query() === "" ? OPTIONS : []);
  const total = (): number => listed().length + optionIds().length;

  const moveTo = (index: number): void => {
    const count = total();
    if (count === 0) {
      hover.set(undefined);
      return;
    }
    const next = (index + count) % count;
    cursor.set(next);
    hover.set(listed()[next]?.id);
  };

  const choose = (index: number, direction: 1 | -1, enter: boolean): void => {
    const theme = listed()[index];
    if (theme !== undefined) {
      if (enter && page.get(THEME) !== theme.id) page.set(THEME, theme.id);
      return;
    }
    const id = optionIds()[index - listed().length];
    const definition = page.definitions.find((d) => d.id === id);
    if (id === undefined || definition === undefined) return;
    const next = stepValue(definition, page.get(id), direction);
    if (next !== undefined) page.set(id, next);
  };

  const target = (): string => listed()[cursor.get()]?.id ?? String(page.get(THEME));
  const edit = (): void => void ctx.actions.run(THEME_STUDIO_OPEN, target());
  const fresh = (): void => void ctx.actions.run(THEME_STUDIO_OPEN);

  // Leaving the editor (or the page) ends the hover preview; a new search starts at its first match.
  let seen = "";
  const stopHover = page.state.subscribe(() => {
    if (page.state.get().panel !== ID) {
      if (hover.get() !== undefined) hover.set(undefined);
      return;
    }
    if (query() !== seen) {
      seen = query();
      moveTo(0);
    }
  });
  const stopPreview = startPreview(ctx, hover);
  // A saved or reset theme reaches the live catalog a moment later; the list follows it.
  const reloads = createStore(0);
  const stopCatalog =
    "subscribe" in ctx.catalog && typeof ctx.catalog.subscribe === "function"
      ? ctx.catalog.subscribe(() => reloads.set((n) => n + 1))
      : () => undefined;

  function View(): ReactElement {
    const { config, theme } = useEnvironment();
    const refocus = useContext(Refocus);
    const { rows: height, columns } = useRenderContext().viewport;
    const { headerRows } = useMetrics();
    const chrome =
      columns < config.responsive.narrowColumns
        ? CHROME_ROWS.narrow
        : height >= 30
          ? CHROME_ROWS.wide
          : CHROME_ROWS.short;
    const editors = config.editors;
    const terminal = useTerminal();
    useStore(page.state, (state) => state);
    const at = useStore(cursor, (index) => index);
    useStore(reloads, (n) => n);
    const themes = listed();
    const chosen = String(page.get(THEME));
    const word = (on: boolean): string => (on ? editors.on : editors.off);
    const optionText = (id: string): [string, string] => {
      if (id === DENSITY) return [editors.densityLabel, String(page.get(DENSITY))];
      if (id === ASCII) return [editors.asciiLabel, word(page.get(ASCII) === true)];
      return [editors.contrastLabel, word(page.get(CONTRAST) === true)];
    };
    const lines: Line[] = [];
    for (const scheme of ["dark", "light"] as const) {
      const group = themes.flatMap((entry, index) => (entry.scheme === scheme ? [index] : []));
      if (group.length === 0) continue;
      lines.push({
        kind: "head",
        text: `${scheme === "dark" ? editors.dark : editors.light} (${group.length})`,
      });
      for (const index of group) lines.push({ kind: "item", index });
    }
    const options = optionIds();
    if (options.length > 0) {
      lines.push({ kind: "head", text: editors.options });
      options.forEach((_id, offset) => lines.push({ kind: "item", index: themes.length + offset }));
    }
    const position = Math.max(
      0,
      lines.findIndex((line) => line.kind === "item" && line.index === at),
    );
    const fit = Math.max(4, height - chrome - headerRows);
    const first = Math.max(0, Math.min(position - Math.floor(fit / 2), lines.length - fit));
    return (
      <PanelFrame
        title={editors.titleThemes}
        hint={fill(editors.hintThemes, {
          // Not named where the terminal keeps the chord; the New theme button stays.
          newTheme: arrives(editors.keyNewTheme, terminal)
            ? `  ${formatChord(editors.keyNewTheme)} new`
            : "",
        })}
      >
        <div className={`flex flex-row flex-wrap ${gap(1)}`}>
          <Button size="compact" tabStop={false} label={editors.buttonEditTheme} onPress={edit} />
          <Button size="compact" tabStop={false} label={editors.buttonNewTheme} onPress={fresh} />
        </div>
        {themes.length === 0 && options.length === 0 && (
          <span className={`${px(1)} text-subtle`}>{editors.noThemes}</span>
        )}
        {lines.slice(first, first + fit).map((line) => {
          if (line.kind === "head") {
            return (
              <span key={line.text} className={`${px(1)} ${theme.typography.strong} text-primary`}>
                {line.text}
              </span>
            );
          }
          const { index } = line;
          const entry = themes[index];
          if (entry !== undefined) {
            const note = [
              ...(ctx.catalog.userIds.has(entry.id)
                ? [shipped.has(entry.id) ? editors.edited : editors.yours]
                : []),
              ...(entry.id === chosen ? [editors.staged] : []),
              ...(entry.id === TERMINAL_THEME_ID && !terminalReports ? [editors.noTerminal] : []),
            ].join("  ");
            return (
              <ListRow
                key={entry.id}
                plain="inset"
                tabStop={false}
                reveal={false}
                selected={index === at}
                testId={`panel-row-${testIdKey(entry.name)}`}
                title={entry.name}
                leading={<ThemeSwatches theme={entry} />}
                accessory={<span className={`shrink-0 ${theme.typography.footnote}`}>{note}</span>}
                onPress={() => {
                  moveTo(index);
                  choose(index, 1, true);
                  refocus();
                }}
              />
            );
          }
          const id = options[index - themes.length] ?? "";
          const [label, value] = optionText(id);
          return (
            <ListRow
              key={id}
              plain="inset"
              tabStop={false}
              reveal={false}
              selected={index === at}
              testId={`panel-row-${testIdKey(label)}`}
              title={label}
              accessory={<span className={`shrink-0 ${theme.typography.footnote}`}>{value}</span>}
              onPress={() => {
                moveTo(index);
                choose(index, 1, true);
                refocus();
              }}
            />
          );
        })}
      </PanelFrame>
    );
  }

  const panel: Panel = {
    id: ID,
    tab: "Theme",
    title: (config: SypiConfig) => config.editors.titleThemes,
    chord: (config: SypiConfig) => config.editors.keyThemes,
    search: (config: SypiConfig) => config.editors.searchThemes,
    enter() {
      page.setQuery("");
      seen = "";
      const at = listed().findIndex((theme) => theme.id === String(page.get(THEME)));
      moveTo(Math.max(0, at));
    },
    key(event: PanelKey, config: SypiConfig) {
      if (pressed(event, config.editors.keyEditTheme)) {
        edit();
        return true;
      }
      if (pressed(event, config.editors.keyNewTheme)) {
        fresh();
        return true;
      }
      if (event.modifiers.length > 0) return false;
      const move = MOVES[event.key];
      if (move !== undefined) {
        const at = cursor.get();
        // Up from the first row leaves the editor for its tab's settings; the list does not wrap.
        if (move < 0 && at === 0) page.openPanel(undefined);
        else moveTo(Math.min(at + move, total() - 1));
        return true;
      }
      const step = STEPS[event.key];
      // Left and right move the caret of a search that has text; they change options otherwise.
      if (step !== undefined && query() === "") {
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
      stopCatalog();
    },
  };
}
