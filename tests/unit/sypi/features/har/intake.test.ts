import { describe, expect, it } from "vitest";
import { createHarIntake } from "../../../../../apps/sypi/src/features/har/intake.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

describe("HAR paste", () => {
  it("attaches a capture in a folder whose name starts with two dots, and refuses the parent", async () => {
    const intake = createHarIntake({ config: createStore(testConfig()) });
    await intake.paste("s", "/w", "/w/..captures/a.har");
    await intake.paste("s", "/w", "/b.har");
    expect(intake.drafts.get()["s"]?.map((draft) => draft.path)).toEqual(["..captures/a.har"]);
  });
});
