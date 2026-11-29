import { describe, expect, it } from "vitest";
import { inMemoryExtensions, type ExtensionDetails } from "../../runtime/extensions.ts";
import { testConfig } from "../../testing/settings.ts";
import { createExtensions } from "./model.ts";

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

const make = (wrap: (real: ReturnType<typeof inMemoryExtensions>) => typeof real) => {
  const config = testConfig();
  const source = wrap(inMemoryExtensions({ "/ext/clock": CLOCK }, []));
  return createExtensions(
    source,
    () => config.extensions,
    () => config.extensionOps,
  );
};

describe("the path field after an install", () => {
  it("keeps what was typed while the install ran", async () => {
    let open!: () => void;
    const gate = { promise: new Promise<void>((resolve) => (open = resolve)) };
    const extensions = make((real) => ({
      ...real,
      install: async (token) => {
        await gate.promise;
        return real.install(token);
      },
    }));
    extensions.setPath("/ext/clock");
    await extensions.reviewTarget({ kind: "path", path: "/ext/clock" });
    const done = extensions.install();
    extensions.setPath("/ext/next");
    open();
    await done;
    expect(extensions.state.get().path).toBe("/ext/next");
  });

  it("is emptied when the runtime installed the package but its reply was superseded", async () => {
    const extensions = make((real) => ({
      ...real,
      install: async (token) => {
        await real.install(token);
        return {
          ok: false as const,
          reason: "profile reply superseded; explicit readback required",
        };
      },
    }));
    extensions.setPath("/ext/clock");
    await extensions.reviewTarget({ kind: "path", path: "/ext/clock" });
    await extensions.install();
    expect(extensions.state.get().installed.map((item) => item.id)).toEqual(["clock"]);
    expect(extensions.state.get().path).toBe("");
  });
});
