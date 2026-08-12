import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const application = readFileSync(new URL("./web/app.js", import.meta.url), "utf8");

describe("remote abort control", () => {
  it("exposes the host session abort command in the bundled workspace", () => {
    expect(application).toContain("api/sessions");
    expect(application).toContain("abort");
    expect(application).toContain("onAbort");
    expect(application).toContain("running");
  });
});
