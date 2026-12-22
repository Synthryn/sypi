import assert from "node:assert/strict";
import test from "node:test";
import { sytuiDependency } from "../../../scripts/release-pack.mjs";

test("pinning SyTUI needs a version", () => {
  const dependencies = { sytui: "file:x.tgz" };
  for (const bad of [undefined, "", "--release", "latest"])
    assert.throws(() => sytuiDependency(dependencies, bad), /needs a version/u);
  assert.deepEqual(sytuiDependency(dependencies, "1.2.3-rc.1"), [
    "sytui",
    "npm:@synthryn/sytui@1.2.3-rc.1",
  ]);
});
