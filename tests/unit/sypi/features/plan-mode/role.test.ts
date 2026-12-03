import { describe, expect, it } from "vitest";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { withPlanRole } from "../../../../../apps/sypi/src/features/plan-mode/role.ts";
import type { PlanPhase } from "../../../../../apps/sypi/src/state/app-state.ts";

function setup(phase: PlanPhase | undefined, enabled: boolean) {
  const roles: (string | undefined)[] = [];
  const base = {
    send: (_text: string, _files?: unknown, _images?: unknown, role?: string) => {
      roles.push(role);
      return Promise.resolve({ ok: true });
    },
  } as unknown as RuntimeControl;
  const control = withPlanRole(base, { phase: () => phase, enabled: () => enabled });
  return { control, roles };
}

describe("withPlanRole", () => {
  it.each<PlanPhase>(["planning", "review"])(
    "sends a %s-phase prompt on the plan role",
    async (phase) => {
      const t = setup(phase, true);
      await t.control.send("go");
      expect(t.roles).toEqual(["plan"]);
    },
  );

  it("leaves the prompt on the session's model when the setting is off, the plan is approved or none is on", async () => {
    for (const [phase, enabled] of [
      ["planning", false],
      ["approved", true],
      [undefined, true],
    ] as const) {
      const t = setup(phase, enabled);
      await t.control.send("go");
      expect(t.roles).toEqual([undefined]);
    }
  });

  it("keeps a role the prompt already names", async () => {
    const t = setup("planning", true);
    await t.control.send("go", undefined, undefined, "vision");
    expect(t.roles).toEqual(["vision"]);
  });
});
