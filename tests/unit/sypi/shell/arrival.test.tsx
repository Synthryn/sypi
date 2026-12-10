import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { useArrival } from "../../../../apps/sypi/src/shell/arrival.ts";
import type { UiMode } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore, type AppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { mountKit } from "../ui/testing.tsx";

/** Draws the opacity the shell of `mode` would have, or "whole". */
function Probe({ app, mode }: { readonly app: AppStore; readonly mode: UiMode }) {
  const style = useArrival(app, mode);
  return <span>{style.opacity === undefined ? "whole" : `faded ${style.opacity.toFixed(2)}`}</span>;
}

const views: { unmount: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});

const store = () =>
  createAppStore({ themeId: "nord", runtime: { profile: "Default", workspace: "/w" } });

async function draw(app: AppStore, mode: UiMode, settings = {}) {
  const { view, redraw } = await mountKit(<Probe app={app} mode={mode} />, settings);
  views.push(view);
  return { frame: view.frame, settle: () => redraw(<Probe app={app} mode={mode} />) };
}

describe("switching between Full and Minimal", () => {
  it("shows the first presentation of a run whole, at once", async () => {
    const view = await draw(store(), "full");
    expect(view.frame()).toContain("whole");
  });

  it("fades the presentation switched to in, and it is whole once the motion is over", async () => {
    const app = store();
    await draw(app, "full");
    const view = await draw(app, "minimal");
    expect(view.frame()).toMatch(/faded 0\.\d\d/);
    await delay(400);
    await view.settle();
    expect(view.frame()).toContain("whole");
  });

  it("does not fade when the same presentation is drawn again", async () => {
    const app = store();
    await draw(app, "full");
    expect((await draw(app, "full")).frame()).toContain("whole");
  });

  it("shows the switch at once when motion is reduced", async () => {
    const app = store();
    await draw(app, "full");
    const view = await draw(app, "minimal", { progress: { reduceMotion: true } });
    expect(view.frame()).toContain("whole");
  });
});
