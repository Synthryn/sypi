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

  it("is emptied when the list showing the superseded install arrives later", async () => {
    let hold = true;
    const extensions = make((real) => ({
      ...real,
      list: async () => {
        const listing = await real.list();
        return hold && listing.ok ? { ...listing, installed: [] } : listing;
      },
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
    expect(extensions.state.get().path).toBe("/ext/clock");
    hold = false;
    await extensions.refresh();
    expect(extensions.state.get().path).toBe("");
  });
});

describe("removing while the profile is still replaying a change", () => {
  const superseded = {
    ok: false as const,
    reason: "profile reply superseded; explicit readback required",
  };

  it("asks again once when the removal was superseded and the package is still listed", async () => {
    let calls = 0;
    const extensions = make((real) => ({
      ...real,
      remove: (id, options) =>
        ++calls === 1 ? Promise.resolve(superseded) : real.remove(id, options),
    }));
    extensions.setPath("/ext/clock");
    await extensions.reviewTarget({ kind: "path", path: "/ext/clock" });
    await extensions.install();
    await extensions.removeWithData("clock");
    await extensions.removeWithData("clock");
    expect(calls).toBe(2);
    expect(extensions.state.get().installed).toEqual([]);
  });

  it("does not ask again when the superseded removal did take effect", async () => {
    let calls = 0;
    const extensions = make((real) => ({
      ...real,
      remove: async (id, options) => {
        calls += 1;
        await real.remove(id, options);
        return superseded;
      },
    }));
    extensions.setPath("/ext/clock");
    await extensions.reviewTarget({ kind: "path", path: "/ext/clock" });
    await extensions.install();
    await extensions.removeWithData("clock");
    await extensions.removeWithData("clock");
    expect(calls).toBe(1);
    expect(extensions.state.get().installed).toEqual([]);
  });
});

const enabledOf = (extensions: ReturnType<typeof make>) =>
  extensions.state.get().installed.find((item) => item.id === "clock")?.enabled;

describe("switching while the profile is still replaying a change", () => {
  const superseded = {
    ok: false as const,
    reason: "profile reply superseded; explicit readback required",
  };

  it("asks again once when the switch was superseded and the package did not change", async () => {
    let calls = 0;
    const extensions = make((real) => ({
      ...real,
      setEnabled: (id, enabled) =>
        ++calls === 1 ? Promise.resolve(superseded) : real.setEnabled(id, enabled),
    }));
    extensions.setPath("/ext/clock");
    await extensions.reviewTarget({ kind: "path", path: "/ext/clock" });
    await extensions.install();
    await extensions.setEnabled("clock", false);
    expect(calls).toBe(2);
    expect(enabledOf(extensions)).toBe(false);
  });

  it("does not ask again when the superseded switch did take effect", async () => {
    let calls = 0;
    const extensions = make((real) => ({
      ...real,
      setEnabled: async (id, enabled) => {
        calls += 1;
        await real.setEnabled(id, enabled);
        return superseded;
      },
    }));
    extensions.setPath("/ext/clock");
    await extensions.reviewTarget({ kind: "path", path: "/ext/clock" });
    await extensions.install();
    await extensions.setEnabled("clock", false);
    expect(calls).toBe(1);
    expect(enabledOf(extensions)).toBe(false);
  });
});
