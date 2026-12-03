import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  changelogStep,
  checkDue,
  compareVersions,
  newestTag,
  tagNames,
} from "../../../../../apps/sypi/src/features/update/decide.ts";

describe("compareVersions", () => {
  it("orders numbers numerically, not as text", () => {
    expect(compareVersions("v0.10.0", "0.9.5")).toBe(1);
    expect(compareVersions("0.5.0", "v0.5.0")).toBe(0);
    expect(compareVersions("1.0.0", "1.2.0")).toBe(-1);
  });
  it("puts a pre-release below its release and orders beta builds by date", () => {
    expect(compareVersions("0.6.0-beta.20260816.6a00fcae", "0.6.0")).toBe(-1);
    expect(compareVersions("0.6.0-beta.20260816.aaaa", "0.6.0-beta.20260807.zzzz")).toBe(1);
    expect(compareVersions("0.5.0", "0.5.0-beta.20260807.6cdb476a")).toBe(1);
  });
  it("gives no answer for something that is not a version", () => {
    expect(compareVersions("unknown", "0.5.0")).toBeUndefined();
  });
});

describe("newestTag", () => {
  const tags = ["v0.5.0", "v0.6.0-beta.20260816.6a00fcae", "nightly", "v0.5.1", "v0.4.9"];
  it("stable skips pre-releases", () => expect(newestTag(tags, "stable")).toBe("v0.5.1"));
  it("beta includes them", () =>
    expect(newestTag(tags, "beta")).toBe("v0.6.0-beta.20260816.6a00fcae"));
  it("is undefined without a version tag", () => expect(newestTag(["x"], "beta")).toBeUndefined());
});

describe("tagNames", () => {
  it("reads names and ignores a malformed answer", () => {
    expect(tagNames([{ name: "v1.0.0" }, { id: 3 }, null])).toEqual(["v1.0.0"]);
    expect(tagNames({ message: "not found" })).toEqual([]);
  });
});

describe("checkDue", () => {
  const base = { enabled: true, offline: false, lastCheck: 0, now: 5 * DAY_MS };
  it("runs when a day has passed", () => expect(checkDue(base)).toBe(true));
  it("waits within the day", () =>
    expect(checkDue({ ...base, lastCheck: base.now - DAY_MS + 1 })).toBe(false));
  it("is off when opted out", () => expect(checkDue({ ...base, enabled: false })).toBe(false));
  it("is skipped offline", () => expect(checkDue({ ...base, offline: true })).toBe(false));
});

describe("changelogStep", () => {
  it("shows once after the version changed", () => {
    expect(changelogStep({ mode: "once", lastVersion: "0.5.0", installed: "0.6.0" })).toBe("show");
    expect(changelogStep({ mode: "once", lastVersion: "0.6.0", installed: "0.6.0" })).toBe("none");
  });
  it("only records on a first run, and when switched off", () => {
    expect(changelogStep({ mode: "once", lastVersion: "", installed: "0.5.0" })).toBe("remember");
    expect(changelogStep({ mode: "off", lastVersion: "0.5.0", installed: "0.6.0" })).toBe(
      "remember",
    );
  });
  it("does nothing when the version is unknown", () =>
    expect(changelogStep({ mode: "once", lastVersion: "0.5.0", installed: "unknown" })).toBe(
      "none",
    ));
});
