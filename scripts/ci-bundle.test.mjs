import assert from "node:assert/strict";
import test from "node:test";
import { downloadBundle } from "./ci-bundle.mjs";

test("refuses untrusted SDK locations before transmitting credentials", async () => {
  for (const url of [
    "https://example.com/",
    "http://git.jarodschupp.com/",
    "https://user:pass@git.jarodschupp.com/",
    "https://git.jarodschupp.com/?token=x",
  ]) {
    await assert.rejects(
      downloadBundle("unused", url, "synthetic", () => assert.fail("network must not run")),
    );
  }
});

test("refuses a changed manifest and disables authenticated redirects", async () => {
  let calls = 0;
  await assert.rejects(
    downloadBundle(
      "unused",
      "https://git.jarodschupp.com/bundle/",
      "synthetic",
      async (url, options) => {
        calls++;
        assert.equal(url.href, "https://git.jarodschupp.com/bundle/manifest.json");
        assert.equal(options.redirect, "error");
        assert.equal(options.headers.Authorization, "Bearer synthetic");
        return new Response("{}");
      },
    ),
    /manifest does not match/,
  );
  assert.equal(calls, 1);
});
