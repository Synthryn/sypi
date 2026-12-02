import { describe, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { createExtensions } from "../../../../../apps/sypi/src/features/extensions/model.ts";

const CLOCK: ExtensionDetails = {
  id: "clock",
  name: "Clock",
  version: "1.0.0",
  description: "Shows the time",
  permissions: { mode: "required", capabilities: [] },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

describe("a review in progress", () => {
  it("shows as reviewing until the runtime answers, and a second press starts nothing", async () => {
    const config = testConfig();
    const real = inMemoryExtensions({ "/ext/clock": CLOCK }, []);
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let calls = 0;
    const extensions = createExtensions(
      {
        ...real,
        review: async (target) => {
          calls += 1;
          await gate;
          return real.review(target);
        },
      },
      () => config.extensions,
      () => config.extensionOps,
    );
    const first = extensions.reviewTarget({ kind: "path", path: "/ext/clock" });
    expect(extensions.state.get().reviewing).toBe(true);
    await extensions.reviewTarget({ kind: "path", path: "/ext/clock" });
    expect(calls).toBe(1);
    open();
    await first;
    expect(extensions.state.get()).toMatchObject({ reviewing: false });
    expect(extensions.state.get().review?.details.id).toBe("clock");
  });
});
