import assert from "node:assert/strict";
import test from "node:test";
import { holdReason } from "../../../scripts/homebrew-due.mjs";

const now = Date.parse("2026-01-10T00:00:00Z");
const old = "2026-01-08T00:00:00Z";
const fresh = "2026-01-09T12:00:00Z";

/** A registry where 2 depends on SyTUI 2, which optionally depends on a native package. */
const registry = (native) => async (name) =>
  ({
    "@synthryn/sypi": {
      time: { 1: "2026-01-01T00:00:00Z", 2: old },
      versions: { 2: { dependencies: { sytui: "npm:@synthryn/sytui@2", react: "^19" } } },
    },
    "@synthryn/sytui": {
      time: { 2: old },
      versions: { 2: { optionalDependencies: { "@synthryn/sytui-linux": "2" } } },
    },
    "@synthryn/sytui-linux": { time: { 2: native }, versions: { 2: {} } },
  })[name];

void test("the tap moves only when every pinned @synthryn package is a day old", async () => {
  assert.equal(await holdReason("2", "1", registry(old), now), undefined);
  assert.match(
    await holdReason("2", "1", registry(fresh), now),
    /sytui-linux@2 .* less than 24 h/u,
  );
});

void test("the tap never moves to the version it has or to an older one", async () => {
  assert.match(await holdReason("2", "2", registry(old), now), /already at 2/u);
  assert.match(await holdReason("1", "2", registry(old), now), /newer than 1/u);
});
