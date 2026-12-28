import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@synthryn/sytui/testing";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { SystemMotionProbe } from "../../../../apps/sypi/src/theme/system-motion.tsx";

describe("the system's reduced-motion setting", () => {
  let view: Awaited<ReturnType<typeof render>> | undefined;
  afterEach(() => view?.unmount());

  const draw = async (
    settings: Record<string, Record<string, unknown>>,
    reducedMotion: boolean,
  ) => {
    const config = createStore(testConfig(settings));
    view = await render(<SystemMotionProbe config={config} />, {
      columns: 20,
      rows: 4,
      styleEnvironment: { reducedMotion },
    });
    await view.rerender(<SystemMotionProbe config={config} />);
    return config;
  };

  it("holds SyPi's animations when the person set nothing", async () => {
    const config = await draw({}, true);
    await vi.waitFor(() => expect(config.get().progress.reduceMotion).toBe(true));
    // A rebuilt configuration (any settings change) keeps the system's answer.
    config.set(testConfig());
    expect(config.get().progress.reduceMotion).toBe(true);
  });

  it("loses to the person's own choice", async () => {
    const config = await draw({ progress: { reduceMotion: false } }, true);
    expect(config.get().progress.reduceMotion).toBe(false);
  });
});
