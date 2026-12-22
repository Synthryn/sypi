import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  changelogStep,
  checkDue,
  compareVersions,
  distTag,
  releaseUrl,
  taggedVersion,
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

describe("dist-tags", () => {
  const body = { latest: "0.1.0-alpha.2", next: "0.1.0-alpha.2.next.20261221" };
  it("follows latest, or next on a nightly build", () => {
    expect(taggedVersion(body, distTag("0.1.0-alpha.1"))).toBe(body.latest);
    expect(taggedVersion(body, distTag("0.1.0-alpha.1.next.20261220"))).toBe(body.next);
    expect(taggedVersion(body, distTag("0.1.1-next.20261220"))).toBe(body.next);
  });
  it("is no answer for a malformed reply", () => {
    expect(taggedVersion({ error: "Not found" }, "latest")).toBeUndefined();
    expect(taggedVersion(null, "latest")).toBeUndefined();
  });
  it("links a release's own notes, and the list for a nightly", () => {
    expect(releaseUrl("0.1.0-alpha.2")).toMatch(/\/releases\/tag\/v0\.1\.0-alpha\.2$/u);
    expect(releaseUrl("0.1.1-next.20261221")).toMatch(/\/releases$/u);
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
