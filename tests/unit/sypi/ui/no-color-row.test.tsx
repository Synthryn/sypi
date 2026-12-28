import { afterEach, expect, it, vi } from "vitest";
import { ListRow } from "../../../../apps/sypi/src/ui/list.tsx";
import { mountKit } from "./testing.tsx";

afterEach(() => vi.unstubAllEnvs());

it("marks the selected row when NO_COLOR takes its fill away", async () => {
  vi.stubEnv("NO_COLOR", "1");
  const t = await mountKit(
    <>
      <ListRow plain="inset" selected title="Chosen" onPress={() => {}} />
      <ListRow plain="inset" title="Other" onPress={() => {}} />
    </>,
    {},
    { columns: 60, rows: 10 },
    {},
    { noColor: true },
  );
  try {
    const frame = t.view.frame();
    expect(frame).toMatch(/›\s*Chosen/u);
    expect(frame).not.toMatch(/›\s*Other/u);
  } finally {
    await t.view.unmount();
  }
});
