import { afterEach, describe, expect, it, vi } from "vitest";
import { useArrival } from "../../../../apps/sypi/src/shell/arrival.ts";
import type { UiMode } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore, type AppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { mountKit } from "../ui/testing.tsx";
import { eventually } from "../../../helpers/eventually.ts";

/** Draws the opacity the shell of `mode` would have, or "whole". */
function Probe({ app, mode }: { readonly app: AppStore; readonly mode: UiMode }) {
  const style = useArrival(app, mode);
  return <span>{style.opacity === undefined ? "whole" : `faded ${style.opacity.toFixed(2)}`}</span>;
}

const views: { unmount: () => Promise<void> }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const view of views.splice(0)) await view.unmount();
});

const store = () =>
  createAppStore({ themeId: "nord", runtime: { profile: "Default", workspace: "/w" } });

async function draw(app: AppStore, mode: UiMode, settings = {}) {
  const { view, redraw } = await mountKit(<Probe app={app} mode={mode} />, settings);
  views.push(view);
  return { frame: view.frame, settle: () => redraw(<Probe app={app} mode={mode} />) };
}

describe("switching between Full and Zen", () => {
  it("shows the first presentation of a run whole, at once", async () => {
    const view = await draw(store(), "full");
    expect(view.frame()).toContain("whole");
  });

  it("fades the presentation switched to in, and it is whole once the motion is over", async () => {
    const app = store();
    await draw(app, "full");
    // Motion reads this clock: held still, a slow draw cannot finish the fade before it is seen.
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const view = await draw(app, "zen");
    expect(view.frame()).toContain("faded 0.00");
    clock.mockReturnValue(1000);
    await eventually(async () => {
      await view.settle();
      expect(view.frame()).toContain("whole");
    });
  });

  it("does not fade when the same presentation is drawn again", async () => {
    const app = store();
    await draw(app, "full");
    expect((await draw(app, "full")).frame()).toContain("whole");
  });

  it("shows the switch at once when motion is reduced", async () => {
    const app = store();
    await draw(app, "full");
    const view = await draw(app, "zen", { progress: { reduceMotion: true } });
    expect(view.frame()).toContain("whole");
  });
});
