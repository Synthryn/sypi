import { render } from "@synthryn/sytui/testing";
import { expect, it } from "vitest";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";

it.each([
  ["pixel", 4],
  ["cell", 2],
  [undefined, 0],
])("on route %s indents %i cells", async (route, indent) => {
  const theme = buildCatalog(builtinThemes()).get(builtinThemes()[0]?.id ?? "");
  if (theme === undefined) throw new Error("no theme");
  const view = await render(
    <div data-route={route} className="flex flex-col">
      <span className="self-start cell:pl-4 pixel:pl-8">K</span>
    </div>,
    { columns: 12, rows: 5, tailwind: { theme: tailwindThemeCss(theme) } },
  );
  const frame = view.frame();
  await view.unmount();
  expect(
    frame
      .split("\n")
      .find((line) => line.includes("K"))
      ?.indexOf("K"),
  ).toBe(indent);
});
