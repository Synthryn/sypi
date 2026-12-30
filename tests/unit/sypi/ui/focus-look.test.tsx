import { render } from "@synthryn/sytui/testing";
import type { ReactElement } from "react";
import { expect, it, vi } from "vitest";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { EnvironmentProvider } from "../../../../apps/sypi/src/theme/context.tsx";
import type { Theme } from "../../../../apps/sypi/src/theme/tokens.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";

import { Button } from "../../../../apps/sypi/src/ui/button.tsx";
import { ChromeButton } from "../../../../apps/sypi/src/ui/chrome-button.tsx";
import { press } from "../../../../apps/sypi/src/features/statusline/press.tsx";

// The frame holds text, not colour: the pixel ring is probed with an indent, the cell fill is not.
// The pseudo-class form: published SyTUI lays nothing out from a `data-[focus-visible]:` variant.
vi.mock(import("../../../../apps/sypi/src/ui/surfaces.tsx"), async (original) => ({
  ...(await original()),
  INSET_RING: "focus-visible:pl-32" as never,
}));

const config = testConfig({});
const found = buildCatalog(builtinThemes()).get(config.theme.id);
if (found === undefined) throw new Error("theme missing");
const theme: Theme = found;
const noop = (): void => undefined;

const CONTROLS: Readonly<Record<string, () => ReactElement>> = {
  "text button": () => <Button label="Alpha" variant="quiet" size="compact" onPress={noop} />,
  "header pill": () => <ChromeButton icon="settings" label="Alpha" testId="alpha" onPress={noop} />,
  "status segment": () =>
    press({ id: "a", action: "a", text: "Alpha" }, "self-start", <span>Alpha</span>),
};

async function focusedColumn(control: () => ReactElement, graphics: boolean): Promise<number> {
  const environment = {
    theme,
    config,
    actions: { run: async () => undefined } as never,
    graphics,
  };
  const view = await render(
    <EnvironmentProvider value={environment}>
      <div className="flex flex-col items-start">{control()}</div>
    </EnvironmentProvider>,
    {
      columns: 40,
      rows: 6,
      renderer: graphics ? "kitty" : "cell",
      tailwind: { theme: tailwindThemeCss(theme) },
    },
  );
  await view.user.keyboard("{Tab}");
  const line =
    view
      .frame()
      .split("\n")
      .find((row) => row.includes("Alpha")) ?? "";
  await view.unmount();
  return line.indexOf("Alpha");
}

it.each(Object.keys(CONTROLS))("a focused %s takes the ring on pixels only", async (name) => {
  const control = CONTROLS[name] ?? (() => <span />);
  expect(
    (await focusedColumn(control, true)) - (await focusedColumn(control, false)),
  ).toBeGreaterThan(0);
});
