import { render } from "@synthryn/sytui/testing";
import type * as Sytui from "@synthryn/sytui";
import { afterEach, expect, it, vi } from "vitest";
import { GraphicsProvider } from "../../../../apps/sypi/src/shell/graphics.tsx";
import { useBarRule } from "../../../../apps/sypi/src/ui/bar-rule.tsx";

// Over SSH the library never reports the probe proof: a Kitty route stays "inferred".
vi.mock("@synthryn/sytui", async (original) => ({
  ...(await original<typeof Sytui>()),
  useEnvironment: () => ({ graphics: { renderer: { value: "kitty", confidence: "inferred" } } }),
}));

let view: Awaited<ReturnType<typeof render>> | undefined;
afterEach(async () => {
  await view?.unmount();
});

function Probe() {
  const { frame, rule } = useBarRule();
  return <span>{`${frame}|${rule === null ? "border" : "overlay"}`}</span>;
}

it("lays a bar out for pixels before the route is proven", async () => {
  view = await render(
    <GraphicsProvider>
      <Probe />
    </GraphicsProvider>,
    { columns: 40, rows: 3 },
  );
  expect(view.frame()).toContain("relative|overlay");
});
