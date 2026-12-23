import { setTimeout as tick } from "node:timers/promises";
import { eventually } from "../../../../helpers/eventually.ts";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { PluginSurface } from "../../../../../apps/sypi/src/runtime/plugins.ts";
import { fakeRuntime, open } from "../../testing/plugin-runtime.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { mountFeature } from "../testing.tsx";
import { pluginNoticesFeature } from "../../../../../apps/sypi/src/features/plugin-notices/index.ts";
import { goalFeature } from "../../../../../apps/sypi/src/features/goal/index.tsx";
import { createToastHub } from "../../../../../apps/sypi/src/features/toasts/hub.ts";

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
    await eventually(async () => {
      await mounted?.settle();
      expect(mounted?.view.frame()).toContain("Migrate billing");
    });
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

  it("keeps a failed background read out of the transcript and the toasts, unlike a command the person ran", async () => {
    const runtime = fakeRuntime({ goal: true, manualOutcomes: true });
    const surface = await open(runtime);
    mounted = await mountFeature(pluginNoticesFeature({ control: controlOf(surface) }), [], {
      settings: { switching: { pluginFailed: "NOPE {command}: {reason}" } },
    });
    const toasts = createToastHub(
      mounted.app,
      () => ({ enabled: true, max: 10, stickyErrors: false }) as never,
    );
    const opened: UiEvent = { type: "session.opened", sessionId: "s1", seq: 1, title: "t" };
    mounted.emit(opened);
    mounted.client.switchSession("s1");
    const texts = () => {
      mounted?.client.flush();
      return Object.values(mounted?.client.get().entities.blocks ?? {}).map((block) => block.text);
    };
    const shown = () => toasts.hub.queue.visibleToasts.map((toast) => toast.content.text);
    try {
      const probed = surface.goal?.state();
      runtime.finish(1, { status: "failed", reason: "not-authorized" });
      await probed;
      expect(runtime.invoked.map((call) => [call.arguments, call.interactive])).toEqual([
        [{ text: "status" }, undefined],
      ]);
      expect(texts()).toEqual([]);
      expect(shown()).toEqual([]);
      const started = surface.goal?.start("Ship");
      runtime.finish(2, { status: "failed", reason: "not-authorized" });
      await started;
      expect(texts()).toEqual(["NOPE goal: not-authorized"]);
      expect(shown()).toHaveLength(1);
      expect(shown()[0]).toContain("not-authorized");
    } finally {
      toasts.dispose();
    }
  });
});
