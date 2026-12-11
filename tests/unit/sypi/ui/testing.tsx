import type { ReactElement } from "react";
import { ThemeProvider, type StyleEnvironment } from "sytui";
import { render } from "sytui/testing";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";
import { applyAppearance } from "../../../../apps/sypi/src/theme/appearance.ts";
import { applyIconPack } from "../../../../apps/sypi/src/theme/icons/apply.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { EnvironmentProvider } from "../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../../../../apps/sypi/src/theme/css.ts";
import { applyOverrides, buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";

const catalog = buildCatalog(builtinThemes());

/** A kit component drawn under the app's environment, with `settings` over the defaults, `overrides` of theme tokens laid over the theme (as `theme.overrides` does) and `style` as the terminal reports it (`noColor` for NO_COLOR). */
export async function mountKit(
  node: ReactElement,
  settings: Record<string, Record<string, unknown>> = {},
  size: { columns: number; rows: number } = { columns: 80, rows: 24 },
  overrides: Parameters<typeof applyOverrides>[1] = {},
  style?: StyleEnvironment,
) {
  const base = catalog.get(testConfig().theme.id);
  if (base === undefined) throw new Error("theme missing");
  const iconed = applyIconPack(
    applyOverrides(base, overrides),
    testConfig(settings),
    catalog.iconPacks,
  );
  const { theme, config } = applyAppearance(iconed.theme, iconed.config);
  const actions = createActionRegistry();
  const wrap = (child: ReactElement) => (
    <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
      <EnvironmentProvider value={{ theme, config, actions, graphics: false }}>
        {child}
      </EnvironmentProvider>
    </ThemeProvider>
  );
  const view = await render(wrap(node), {
    ...size,
    tailwind: { theme: tailwindThemeCss(theme) },
    ...(style === undefined ? {} : { styleEnvironment: style }),
  });
  return { view, actions, redraw: (next: ReactElement) => view.rerender(wrap(next)) };
}
