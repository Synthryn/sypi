import { useContext, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Separator, useRenderContext, type DirectHandle } from "sytui";
import { GemMark } from "../../shell/gem-mark.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { builtinThemes } from "../../theme/themes/builtin.ts";
import {
  Badge,
  Card,
  EmptyState,
  Refocus,
  Reveal,
  SearchField,
  Segmented,
  gap,
  gapY,
  px,
  py,
  testIdKey,
} from "../../ui/index.ts";
import { FitScroll } from "./fit-scroll.tsx";
import type { OnboardingPage, ThemeChoice } from "./page.ts";

type SchemeFilter = "all" | "dark" | "light";

interface SwatchTriple {
  readonly canvas: string;
  readonly accent: string;
  readonly ink: string;
}

let cachedSwatches: ReadonlyMap<string, SwatchTriple> | undefined;

function swatchMap(): ReadonlyMap<string, SwatchTriple> {
  if (cachedSwatches !== undefined) return cachedSwatches;
  const map = new Map<string, SwatchTriple>();
  for (const spec of builtinThemes()) {
    const { canvas, accent, ink } = spec.colors ?? {};
    const fallbackInk = spec.scheme === "light" ? "#1d1b18" : "#ececf0";
    map.set(spec.id, {
      canvas: canvas ?? (spec.scheme === "light" ? "#e1dacc" : "#131316"),
      accent: accent ?? (spec.scheme === "light" ? "#a23f26" : "#f16a46"),
      ink: ink ?? fallbackInk,
    });
  }
  cachedSwatches = map;
  return map;
}

/**
 * Live miniature session preview drawn with the active theme's semantic tokens.
 * Uses `GemMark` (which paints in `theme.colors.ink`, >= 4.5:1 contrast on Paper light theme)
 * so the user evaluates real contrast and hierarchy instead of abstract color chips.
 */
function ThemePreview(): ReactElement {
  const { config, theme } = useEnvironment();
  const dot = config.appearance.ascii ? "*" : "\u25cf";
  return (
    <div
      data-testid="onboarding-theme-preview"
      data-theme-id={theme.id}
      data-gem-color={theme.colors.ink}
      className={`flex flex-col shrink-0 rounded-card border border-hair bg-canvas ${px(2)} ${py(1)} ${gapY(0)}`}
    >
      <div className={`flex flex-row items-center ${gap(1)}`}>
        <GemMark rows={1} />
        <span className={`${theme.typography.footnote} text-subtle flex-1 min-w-0 truncate`}>
          workspace · main
        </span>
        <Badge tone="muted">{theme.scheme === "light" ? "Light" : "Dark"}</Badge>
      </div>
      <div className={`flex flex-row items-center rounded-control bg-surface ${px(1)} ${gap(1)}`}>
        <span style={{ color: theme.colors.accent }}>{dot}</span>
        <span className={`${theme.typography.strong} text-ink shrink-0`}>Read</span>
        <span className="text-subtle flex-1 min-w-0 truncate">src/checkout.ts</span>
        <Badge tone="muted">48 lines</Badge>
      </div>
      <span className="text-ink break-words">
        The charge call has no retry. I will add one with backoff.
      </span>
      <div className={`flex flex-row items-center rounded-control bg-surface ${px(1)} ${gap(1)}`}>
        <span style={{ color: theme.colors.success }}>{dot}</span>
        <span className={`${theme.typography.strong} text-ink shrink-0`}>Write</span>
        <span className="text-subtle flex-1 min-w-0 truncate">src/checkout.ts</span>
        <Badge tone="success">+3 -1</Badge>
      </div>
    </div>
  );
}

/** One theme row with selection marker, name, and 3-dot palette swatch. */
function ThemeRow({
  theme,
  chosen,
  swatch,
  onPress,
}: {
  readonly theme: ThemeChoice;
  readonly chosen: boolean;
  readonly swatch: SwatchTriple;
  readonly onPress: () => void;
}): ReactElement {
  const { config, theme: look } = useEnvironment();
  const text = config.onboarding.text;
  const refocus = useContext(Refocus);
  const reveal = useContext(Reveal);
  const node = useRef<DirectHandle>(null);
  const dot = config.appearance.ascii ? "*" : "\u25cf";
  useEffect(() => {
    if (chosen && node.current !== null) reveal(node.current);
  }, [chosen, reveal]);
  return (
    <div
      ref={node}
      data-testid={`onboarding-theme-${testIdKey(theme.id)}`}
      className={`flex flex-row items-center gap-1 px-1 rounded-field ${chosen ? "bg-selected" : "hover:bg-raised"}`}
      // A pointer handler, not `onClick`: a clickable row takes focus, and arrows already choose rows.
      onPointerDown={() => {
        onPress();
        refocus();
      }}
    >
      <span className={`shrink-0 ${chosen ? "text-accent" : "text-subtle"}`}>
        {chosen ? text["optionOn"] : text["optionOff"]}
      </span>
      <span
        className={`flex-1 min-w-0 truncate ${chosen ? `${look.typography.strong} text-accent` : "text-ink"}`}
      >
        {theme.name}
      </span>
      <div className="flex flex-row shrink-0" aria-hidden>
        <span style={{ color: swatch.canvas }}>{dot}</span>
        <span style={{ color: swatch.accent }}>{dot}</span>
        <span style={{ color: swatch.ink }}>{dot}</span>
      </div>
    </div>
  );
}

/** One theme as a card of the full layout: radio mark, name over its scheme, and the palette swatch. */
function ThemeCard({
  theme,
  chosen,
  swatch,
  onPress,
}: {
  readonly theme: ThemeChoice;
  readonly chosen: boolean;
  readonly swatch: SwatchTriple;
  readonly onPress: () => void;
}): ReactElement {
  const { config, theme: look } = useEnvironment();
  const text = config.onboarding.text;
  const refocus = useContext(Refocus);
  const reveal = useContext(Reveal);
  const node = useRef<DirectHandle>(null);
  const dot = config.appearance.ascii ? "*" : "\u25cf";
  useEffect(() => {
    if (chosen && node.current !== null) reveal(node.current);
  }, [chosen, reveal]);
  return (
    <div
      ref={node}
      data-testid={`onboarding-theme-${testIdKey(theme.id)}`}
      className="flex-1 min-w-0"
      onPointerDown={() => {
        onPress();
        refocus();
      }}
    >
      <Card compact fill="bg-raised" outline={chosen ? "border-accent" : "border-hair"}>
        <div className={`flex flex-row items-center ${gap(1)}`}>
          <span className={`shrink-0 ${chosen ? "text-accent" : "text-subtle"}`}>
            {chosen ? text["optionOn"] : text["optionOff"]}
          </span>
          <div className="flex flex-col flex-1 min-w-0">
            <span className={`truncate text-ink ${look.typography.strong}`}>{theme.name}</span>
            <span className={`truncate ${look.typography.footnote}`}>
              {theme.scheme === "light"
                ? (text["themeLightHeading"] ?? "Light")
                : (text["themeDarkHeading"] ?? "Dark")}
            </span>
          </div>
          <div className="flex flex-row shrink-0" aria-hidden>
            <span style={{ color: swatch.canvas }}>{dot}</span>
            <span style={{ color: swatch.accent }}>{dot}</span>
            <span style={{ color: swatch.ink }}>{dot}</span>
          </div>
        </div>
      </Card>
    </div>
  );
}

/**
 * The theme step: live miniature session preview above an All/Dark/Light segmented filter,
 * search field, and 2-column theme grid with palette swatches.
 */
export function ThemeColumns({
  page,
  current,
}: {
  readonly page: OnboardingPage;
  readonly current: string | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const { columns } = useRenderContext().viewport;
  const [scheme, setScheme] = useState<SchemeFilter>("all");
  const [query, setQuery] = useState("");
  const [dark, light] = page.themeColumns();
  const swatches = useMemo(() => swatchMap(), []);
  const fallbackSwatch: SwatchTriple = {
    canvas: theme.colors.canvas,
    accent: theme.colors.accent,
    ink: theme.colors.ink,
  };
  const swatchFor = (id: string): SwatchTriple => swatches.get(id) ?? fallbackSwatch;

  const needle = query.trim().toLowerCase();
  const matches = (choice: ThemeChoice): boolean =>
    needle === "" ? true : `${choice.name} ${choice.id}`.toLowerCase().includes(needle);
  const darkMatches = scheme === "light" ? [] : dark.filter(matches);
  const lightMatches = scheme === "dark" ? [] : light.filter(matches);
  const combined = [...darkMatches, ...lightMatches];

  const chooseScheme = (next: string): void => {
    const filter = next as SchemeFilter;
    setScheme(filter);
    if (filter === "all") return;
    const pool = filter === "dark" ? dark.filter(matches) : light.filter(matches);
    const activeChoice = [...dark, ...light].find((item) => item.id === current);
    if (activeChoice?.scheme !== filter && pool[0] !== undefined) {
      page.selectTheme(pool[0].id);
    }
  };

  const renderColumn = (heading: string, list: readonly ThemeChoice[]): ReactElement => (
    <div className="flex flex-col flex-1 min-w-0">
      <span className={`px-1 text-subtle ${theme.typography.strong}`}>{heading}</span>
      {list.map((choice) => (
        <ThemeRow
          key={choice.id}
          theme={choice}
          chosen={choice.id === current}
          swatch={swatchFor(choice.id)}
          onPress={() => page.selectTheme(choice.id)}
        />
      ))}
    </div>
  );

  const cards = useUiMode() === "full";
  const showTwoSchemeColumns = !cards && scheme === "all" && needle === "";
  const narrow = columns < 52;

  return (
    <div className={`flex flex-col ${cards ? "flex-1 min-h-0" : ""} ${gapY(1)}`}>
      <ThemePreview />
      <div className={`flex ${narrow ? "flex-col" : "flex-row items-center"} ${gap(1)}`}>
        <Segmented
          testId="onboarding-theme-scheme"
          label="Theme type"
          value={scheme}
          onChange={chooseScheme}
          segments={[
            { id: "all", label: "All" },
            { id: "dark", label: text["themeDarkHeading"] ?? "Dark" },
            { id: "light", label: text["themeLightHeading"] ?? "Light" },
          ]}
        />
        <div className="flex-1 min-w-0">
          <SearchField
            testId="onboarding-theme-search"
            label="Search themes"
            placeholder="Search themes"
            value={query}
            onChange={setQuery}
          />
        </div>
      </div>
      {combined.length === 0 ? (
        <EmptyState
          testId="onboarding-theme-empty"
          icon="search"
          title="No themes match"
          hint={`Nothing matches “${query}”.`}
          actionLabel="Clear search"
          onAction={() => setQuery("")}
        />
      ) : showTwoSchemeColumns ? (
        <div data-testid="onboarding-theme-columns" className="flex flex-row gap-1">
          {renderColumn(text["themeDarkHeading"] ?? "Dark", darkMatches)}
          <Separator orientation="vertical" />
          {renderColumn(text["themeLightHeading"] ?? "Light", lightMatches)}
        </div>
      ) : cards ? (
        <FitScroll>
          {Array.from({ length: Math.ceil(combined.length / (narrow ? 1 : 2)) }, (_, row) => (
            <div key={row} className={`flex flex-row shrink-0 ${gap(1)}`}>
              {combined
                .slice(row * (narrow ? 1 : 2), (row + 1) * (narrow ? 1 : 2))
                .map((choice) => (
                  <ThemeCard
                    key={choice.id}
                    theme={choice}
                    chosen={choice.id === current}
                    swatch={swatchFor(choice.id)}
                    onPress={() => page.selectTheme(choice.id)}
                  />
                ))}
            </div>
          ))}
        </FitScroll>
      ) : (
        <div data-testid="onboarding-theme-columns" className="flex flex-row gap-1">
          {narrow ? (
            <div className="flex flex-col flex-1 min-w-0">
              {combined.map((choice) => (
                <ThemeRow
                  key={choice.id}
                  theme={choice}
                  chosen={choice.id === current}
                  swatch={swatchFor(choice.id)}
                  onPress={() => page.selectTheme(choice.id)}
                />
              ))}
            </div>
          ) : (
            <>
              <div className="flex flex-col flex-1 min-w-0">
                {combined
                  .filter((_, idx) => idx % 2 === 0)
                  .map((choice) => (
                    <ThemeRow
                      key={choice.id}
                      theme={choice}
                      chosen={choice.id === current}
                      swatch={swatchFor(choice.id)}
                      onPress={() => page.selectTheme(choice.id)}
                    />
                  ))}
              </div>
              <div className="flex flex-col flex-1 min-w-0">
                {combined
                  .filter((_, idx) => idx % 2 === 1)
                  .map((choice) => (
                    <ThemeRow
                      key={choice.id}
                      theme={choice}
                      chosen={choice.id === current}
                      swatch={swatchFor(choice.id)}
                      onPress={() => page.selectTheme(choice.id)}
                    />
                  ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
