import type { ReactElement } from "react";
import { ThemeProvider } from "sytui";
import { render } from "sytui/testing";
import { createActionRegistry } from "../actions/registry.ts";
import { applyAppearance } from "../theme/appearance.ts";
import { applyIconPack } from "../theme/icons/apply.ts";
import { testConfig } from "../testing/settings.ts";
import { EnvironmentProvider } from "../theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../theme/css.ts";
import { buildCatalog } from "../theme/registry.ts";
import { builtinThemes } from "../theme/themes/builtin.ts";

const catalog = buildCatalog(builtinThemes());

/** A kit component drawn under the app's environment, with `settings` over the defaults. */
export async function mountKit(
  node: ReactElement,
  settings: Record<string, Record<string, unknown>> = {},
  size: { columns: number; rows: number } = { columns: 80, rows: 24 },
) {
  const base = catalog.get(testConfig().theme.id);
  if (base === undefined) throw new Error("theme missing");
  const iconed = applyIconPack(base, testConfig(settings), catalog.iconPacks);
  const { theme, config } = applyAppearance(iconed.theme, iconed.config);
  const actions = createActionRegistry();
  const wrap = (child: ReactElement) => (
    <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
      <EnvironmentProvider value={{ theme, config, actions, graphics: false }}>
        {child}
      </EnvironmentProvider>
    </ThemeProvider>
  );
  const view = await render(wrap(node), { ...size, tailwind: { theme: tailwindThemeCss(theme) } });
  return { view, actions, redraw: (next: ReactElement) => view.rerender(wrap(next)) };
}
