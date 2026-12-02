import { describe, expect, it } from "vitest";
import { shortDigest, wrapPath } from "../../../../../apps/sypi/src/features/extensions/review.tsx";

describe("review text", () => {
  it("cuts the middle out of a long digest and keeps both ends", () => {
    const digest = `sha256:${"ab".repeat(16)}${"cd".repeat(16)}`;
    const short = shortDigest(digest);
    expect(short).toBe(`${digest.slice(0, 12)}\u2026${digest.slice(-8)}`);
    expect(short.length).toBeLessThan(digest.length);
  });

  it("keeps a short digest whole", () => {
    expect(shortDigest("sha256:abc")).toBe("sha256:abc");
  });

  it("wraps a path after a / or -, never inside a word", () => {
    const path = "/private/tmp/a-very-long-directory-name/sypi-advisor-0.1.0.tgz";
    const lines = wrapPath(path, 24);
    expect(lines.join("")).toBe(path);
    expect(lines.filter((line) => line.length > 24)).toEqual([]);
    expect(lines.slice(0, -1).filter((line) => !/[/-]$/u.test(line))).toEqual([]);
  });

  it("keeps a short path on one line and cuts only a word wider than the line", () => {
    expect(wrapPath("/a/b.tgz", 40)).toEqual(["/a/b.tgz"]);
    expect(wrapPath("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });
});
