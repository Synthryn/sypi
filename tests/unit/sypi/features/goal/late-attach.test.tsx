import { setTimeout as tick } from "node:timers/promises";
import { eventually } from "../../../../helpers/eventually.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerDefaultActions } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { GoalControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { lateRuntime } from "../../testing/late-session.ts";
import { mountFeature } from "../testing.tsx";
import { goalFeature } from "../../../../../apps/sypi/src/features/goal/index.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const GOAL: GoalControl = {
  state: () =>
    Promise.resolve({
      objective: "Migrate billing",
      status: "active",
      step: 1,
      tokensUsed: 0,
      elapsedSeconds: 0,
    }),
  onChanged: () => () => undefined,
  start: () => Promise.resolve({ ok: true }),
  resume: () => Promise.resolve({ ok: true }),
  pause: () => Promise.resolve({ ok: true }),
  complete: () => Promise.resolve({ ok: true }),
  drop: () => Promise.resolve({ ok: true }),
};

describe("features that read a runtime capability when they install", () => {
  it("shows the goal card for a goal package that only the late-attached runtime has", async () => {
    const t = lateRuntime("/w", { goal: GOAL });
    mounted = await mountFeature(goalFeature({ control: t.switched.control }), ["sidebar.right"], {
      before: ({ slots }) => slots.declare("sidebar.right", () => <></>),
    });
    await tick(0);
    await mounted.settle();
    expect(mounted.view.frame()).not.toContain("Migrate billing");
    await t.attach();
    await eventually(async () => {
      await mounted?.settle();
      expect(mounted?.view.frame()).toContain("Migrate billing");
    });
  });

  it("installs in the app, which declares every shipped action first, and gives them back", async () => {
    const pause = vi.fn<GoalControl["pause"]>(() => Promise.resolve({ ok: true }));
    const t = lateRuntime("/w", { goal: { ...GOAL, pause } });
    mounted = await mountFeature(goalFeature({ control: t.switched.control }), ["sidebar.right"], {
      before: ({ actions, slots }) => {
        slots.declare("sidebar.right", () => <></>);
        registerDefaultActions(actions, {
          store: createAppStore({
            themeId: "sypi-dark",
            runtime: { profile: "Default", workspace: "/w" },
          }),
          catalog: buildCatalog(builtinThemes()),
          exit: () => undefined,
        });
      },
    });
    const { actions, uninstall, view } = mounted;
    await t.attach();
    await eventually(() => expect(view.frame()).toContain("Migrate billing"));
    expect(actions.get("goal.toggle")?.keys).toEqual(["alt+shift+g"]);
    expect(await actions.run("goal.toggle")).toEqual({ ok: true });
    expect(pause).toHaveBeenCalledTimes(1);

    uninstall();
    expect(await actions.run("goal.toggle")).toMatchObject({ ok: false });
    expect(await actions.run("goal.complete")).toMatchObject({ ok: false });
    expect(pause).toHaveBeenCalledTimes(1);
  });
});
