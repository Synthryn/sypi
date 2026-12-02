import { describe, expect, it } from "vitest";
import { render } from "sytui/testing";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { EnvironmentProvider } from "../../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss } from "../../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { loadMountain } from "../../../../../apps/sypi/src/features/hero/art/load.ts";
import { HeroArt } from "../../../../../apps/sypi/src/features/hero/view.tsx";

const catalog = buildCatalog(builtinThemes());
const theme = catalog.themes[0];

async function frameOf(render_: "auto" | "image"): Promise<string> {
  if (theme === undefined) throw new Error("theme missing");
  await loadMountain();
  const config = testConfig({ hero: { render: render_ } });
  const element = (
    <EnvironmentProvider value={{ theme, config, actions: createActionRegistry(), graphics: true }}>
      <div className="flex flex-col h-full w-full">
        <HeroArt opacity={1} />
      </div>
    </EnvironmentProvider>
  );
  const view = await render(element, {
    columns: 120,
    rows: 40,
    tailwind: { theme: tailwindThemeCss(theme) },
  });
  for (let pass = 0; pass < 5; pass += 1) {
    await new Promise((done) => setImmediate(done));
    await view.rerender(element);
  }
  const frame = view.frame();
  await view.unmount();
  return frame;
}

describe("the landing artwork on a terminal whose graphics no probe has confirmed", () => {
  it("draws braille instead of letting the engine print the picture's name", async () => {
    const frame = await frameOf("auto");
    expect(frame).not.toMatch(/\bImage\b/u);
    expect(frame.match(/[\u2801-\u28ff]/gu)?.length ?? 0).toBeGreaterThan(100);
  });
});
