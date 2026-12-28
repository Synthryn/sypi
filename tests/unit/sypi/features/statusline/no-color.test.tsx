import { afterEach, expect, it, vi } from "vitest";
import { mountFeature } from "../testing.tsx";
import { createStatusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
  vi.unstubAllEnvs();
});

it("counts the brackets NO_COLOR puts round a pressable segment, on one row", async () => {
  vi.stubEnv("NO_COLOR", "1");
  const sources = {
    git: async () => null,
    battery: async () => null,
    versions: async () => ({}),
    load: () => ({ load1: 0, cpus: 1 }),
  };
  mounted = await mountFeature(
    createStatusline({ sources, usage: () => async () => undefined }),
    ["statusline"],
    {
      settings: { statusline: { left: "runtime,workspace,profile", right: "" } },
      columns: 35,
      style: { noColor: true },
    },
  );
  const t = mounted;
  for (const id of ["status.open", "projects.open", "model.pick", "profile.pick"]) {
    t.actions.provide({ id, title: id, run: () => {} });
  }
  t.config.set(t.config.get());
  await new Promise((resolve) => setTimeout(resolve, 200));
  await t.settle();
  const lines = t.view.frame().trim().split("\n");
  expect(lines).toHaveLength(1);
  expect(lines[0]?.split("[").length).toBe(lines[0]?.split("]").length);
});
