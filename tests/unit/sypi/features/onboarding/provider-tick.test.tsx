import { describe, expect, it } from "vitest";
import { freshRoot, mountOnboarding } from "./harness.tsx";

describe("onboarding step list", () => {
  it("does not tick the provider step when no provider was connected", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 120,
      rows: 60,
    });
    // Welcome, starter and import come first; the fourth arrow leaves the provider step.
    await m.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(m.frame()).toContain("Sign in to providers");
    await m.keys("{Tab}{ArrowRight}");
    expect(m.view.queryByRole("button", { name: /^Go to step 4: .*\(skipped\)$/u })).not.toBeNull();
  });
});
