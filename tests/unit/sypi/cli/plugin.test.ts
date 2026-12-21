import { expect, it } from "vitest";
import { run } from "../../../../apps/sypi/src/cli/plugin.ts";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../apps/sypi/src/runtime/extensions.ts";
import { harness } from "./support.ts";

const details: ExtensionDetails = {
  id: "demo",
  name: "Demo",
  version: "1.2.0",
  description: "A demo",
  permissions: { mode: "required", capabilities: ["network"] },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

function withSource() {
  const h = harness();
  const source = inMemoryExtensions({ "catalog:demo": details });
  let closed = 0;
  return {
    h: Object.assign(h, {
      extensions: () =>
        Promise.resolve({ source, close: () => Promise.resolve(void (closed += 1)) }),
    }),
    closed: () => closed,
  };
}

it("installs from a catalog id, lists it, removes it and releases the runtime each time", async () => {
  const { h, closed } = withSource();
  expect(await run(["install", "demo"], h)).toBe(0);
  expect(h.text()).toContain("Installed demo.");
  expect(h.text()).toContain("permissions: network");
  h.stdout.length = 0;
  expect(await run(["list"], h)).toBe(0);
  expect(h.text()).toContain("demo  1.2.0");
  h.stdout.length = 0;
  expect(await run(["remove", "demo"], h)).toBe(0);
  expect(await run(["list"], h)).toBe(0);
  expect(h.text()).not.toContain("demo  1.2.0");
  expect(closed()).toBe(4);
});

it("reports an unknown package and bad usage with a failing exit code", async () => {
  const { h } = withSource();
  expect(await run(["install", "nothing"], h)).toBe(1);
  expect(h.stderr.join("")).toContain("no package there");
  expect(await run(["install"], h)).toBe(2);
  expect(await run(["list", "extra"], h)).toBe(2);
  expect(await run(["frobnicate"], h)).toBe(2);
});
