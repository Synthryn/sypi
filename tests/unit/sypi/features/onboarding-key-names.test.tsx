import { afterEach, describe, expect, it } from "vitest";
import { StepHead } from "../../../../apps/sypi/src/features/onboarding/step-head.tsx";
import { mountKit } from "../ui/testing.tsx";

describe("key names in setup text", () => {
  let mounted: Awaited<ReturnType<typeof mountKit>> | undefined;
  afterEach(() => mounted?.view.unmount());

  it("name the chord bound to the command palette", async () => {
    mounted = await mountKit(<span />, {
      actions: { keymap: { "palette.open": { keys: ["alt+y"] } } },
    });
    mounted.actions.provide({ id: "palette.open", run: () => {} });
    await mounted.redraw(<StepHead id="done" badge={0} airy={false} />);
    expect(mounted.view.frame()).toContain("Alt+Y for every command");
  });
});
