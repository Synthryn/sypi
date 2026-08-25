import { describe, expect, it } from "vitest";
import { getSyPiUserAgent } from "../src/utils/pi-user-agent.ts";

describe("getSyPiUserAgent", () => {
  it("formats the SyPi user agent", () => {
    const runtime = process.versions.bun
      ? `bun/${process.versions.bun}`
      : `node/${process.version}`;
    const userAgent = getSyPiUserAgent("1.2.3");

    expect(userAgent).toBe(`sypi/1.2.3 (${process.platform}; ${runtime}; ${process.arch})`);
    expect(userAgent).toMatch(/^sypi\/[^\s()]+ \([^;()]+;\s*[^;()]+;\s*[^()]+\)$/);
  });
});
