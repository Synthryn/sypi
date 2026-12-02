import { setTimeout as tick } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { PluginSurface } from "../../../../../apps/sypi/src/runtime/plugins.ts";
import { fakeRuntime, open } from "../../testing/plugin-runtime.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { mountFeature } from "../testing.tsx";
import { pluginNoticesFeature } from "../../../../../apps/sypi/src/features/plugin-notices/index.ts";
import { goalFeature } from "../../../../../apps/sypi/src/features/goal/index.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const controlOf = (surface: PluginSurface): RuntimeControl =>
  ({ goal: surface.goal, onPluginFailure: surface.onFailure }) as unknown as RuntimeControl;

describe("plugins that change while the app runs", () => {
  it("shows the goal card once the goal package is installed after connecting", async () => {
    const runtime = fakeRuntime({});
    runtime.setGoal("Migrate billing", "active", 1);
    const surface = await open(runtime);
    mounted = await mountFeature(goalFeature({ control: controlOf(surface) }), ["sidebar.right"], {
      before: ({ slots }) => slots.declare("sidebar.right", () => <></>),
    });
    await tick(0);
    await mounted.settle();
    expect(mounted.view.frame()).not.toContain("Migrate billing");
    runtime.install("goal");
    await tick(60);
    await mounted.settle();
    expect(mounted.view.frame()).toContain("Migrate billing");
  });

  it("says in the transcript that a command the runtime accepted then failed, in the settings' words", async () => {
    const runtime = fakeRuntime({ goal: true, manualOutcomes: true });
    const surface = await open(runtime);
    mounted = await mountFeature(pluginNoticesFeature({ control: controlOf(surface) }), [], {
      settings: { switching: { pluginFailed: "NOPE {command}: {reason}" } },
    });
    const opened: UiEvent = { type: "session.opened", sessionId: "s1", seq: 1, title: "t" };
    mounted.emit(opened);
    mounted.client.switchSession("s1");
    const started = surface.goal?.start("Ship");
    runtime.finish(1, { status: "failed", reason: "transition refused" });
    await started;
    mounted.client.flush();
    const { entities } = mounted.client.get();
    const texts = Object.values(entities.blocks).map((block) => block.text);
    expect(texts).toEqual(["NOPE goal: transition refused"]);
  });
});
