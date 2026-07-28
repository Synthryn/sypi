import { describe, expect, it } from "vitest";
import { classifyBullet, priorityFor } from "./triage.ts";

describe("classifyBullet", () => {
  it("matches a provider/model bullet", () => {
    expect(classifyBullet("Added Kimi K2 to the model catalog", "Added")).toEqual(["provider"]);
  });

  it("matches an oauth bullet", () => {
    expect(classifyBullet("Fixed a token refresh race in /login", "Fixed")).toEqual(["oauth"]);
  });

  it("matches protocol via Breaking Changes heading even without protocol keywords", () => {
    expect(classifyBullet("Renamed the config field", "Breaking Changes")).toEqual(["protocol"]);
  });

  it("matches protocol via keyword outside Breaking Changes", () => {
    expect(classifyBullet("Changed the tool-calling format for the RPC layer", "Changed")).toEqual([
      "protocol",
    ]);
  });

  it("matches security via a GHSA/CVE reference", () => {
    expect(classifyBullet("Fixed GHSA-j3f2-48v5-ccww in the SSE parser", "Fixed")).toEqual([
      "security",
    ]);
  });

  it("treats an unexplained dependency bump as security-until-checked", () => {
    expect(classifyBullet("Updated protobufjs to 7.6.5", "Fixed")).toEqual(["security"]);
  });

  it("does not double-flag a dependency bump that already names a provider", () => {
    // The provider match is the "stated rationale" — no separate security flag needed.
    expect(classifyBullet("Updated the Anthropic SDK to 1.2.3", "Fixed")).toEqual(["provider"]);
  });

  it("is out of scope when nothing matches", () => {
    expect(classifyBullet("Tweaked the status bar spinner color", "Changed")).toEqual([]);
  });

  it("can land a bullet in more than one bucket", () => {
    expect(
      classifyBullet("Anthropic OAuth device authorization flow fix", "Fixed").toSorted(),
    ).toEqual(["oauth", "provider"].toSorted());
  });
});

describe("priorityFor", () => {
  it("is high for security", () => {
    expect(priorityFor(["security"], "Fixed")).toBe("high");
  });

  it("is high for oauth", () => {
    expect(priorityFor(["oauth"], "Fixed")).toBe("high");
  });

  it("is high for any Breaking Changes bullet regardless of bucket", () => {
    expect(priorityFor(["provider"], "Breaking Changes")).toBe("high");
  });

  it("is normal otherwise", () => {
    expect(priorityFor(["provider"], "Added")).toBe("normal");
    expect(priorityFor(["protocol"], "Changed")).toBe("normal");
  });
});
