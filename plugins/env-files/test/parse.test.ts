import { describe, expect, it } from "vitest";
import { parseDotenv } from "../src/dotenv.ts";
import { looksSecret, mask } from "../src/secrets.ts";
import { DEFAULTS } from "../src/config.ts";

const values = (text: string) =>
  Object.fromEntries(parseDotenv(text).entries.map((entry) => [entry.key, entry.value]));

describe("dotenv parsing", () => {
  it("reads plain, exported, spaced and quoted values with inline comments", () => {
    const text = [
      "# comment",
      "PLAIN=one",
      "export EXPORTED=two",
      "SPACED = three  ",
      'DOUBLE="four # not a comment" # but this is',
      "SINGLE='five\\n'",
      "COMMENTED=six # trailing",
      "EMPTY=",
      'QUOTED_EMPTY=""',
      "URL=https://x.test/a#frag",
    ].join("\n");
    expect(values(text)).toEqual({
      PLAIN: "one",
      EXPORTED: "two",
      SPACED: "three",
      DOUBLE: "four # not a comment",
      SINGLE: "five\\n",
      COMMENTED: "six",
      EMPTY: "",
      QUOTED_EMPTY: "",
      URL: "https://x.test/a#frag",
    });
  });

  it("reads a quoted value that spans lines and keeps counting lines after it", () => {
    const parsed = parseDotenv('KEY="a\nb\nc"\nAFTER=1\n');
    expect(parsed.entries.map((entry) => [entry.key, entry.value, entry.line])).toEqual([
      ["KEY", "a\nb\nc", 1],
      ["AFTER", "1", 4],
    ]);
  });

  it("handles CRLF files and a byte order mark", () => {
    expect(values("\uFEFFA=1\r\nB=2\r\n")).toEqual({ A: "1", B: "2" });
  });

  it("names why a line is malformed without quoting it", () => {
    const parsed = parseDotenv(
      [
        "JUSTAKEY",
        "BAD KEY=1",
        "1ST=a",
        "YAML: value",
        'TAIL="x" junk',
        "OK=1",
        'OPEN="never closed',
      ].join("\n"),
    );
    expect(parsed.problems.map((item) => [item.line, item.reason])).toEqual([
      [1, "no = after the key"],
      [2, "the key is not a valid name"],
      [3, "the key is not a valid name"],
      [4, "uses : instead of ="],
      [5, "text after the closing quote"],
      [7, "the quote is never closed"],
    ]);
    expect(JSON.stringify(parsed.problems)).not.toContain("JUSTAKEY");
    expect(parsed.entries.map((entry) => entry.key)).toEqual(["OK"]);
  });
});

describe("secret detection", () => {
  const ghp = ["ghp_", "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6"].join("");
  it("knows token shapes and passwords in URLs", () => {
    expect(looksSecret("X", ghp, DEFAULTS)).toBe("GitHub token");
    expect(looksSecret("DB", "postgres://app:s3cretPass9@db.internal/app", DEFAULTS)).toBe(
      "password in a URL",
    );
    expect(looksSecret("DB", "postgres://app:${DB_PASS}@db/app", DEFAULTS)).toBeUndefined();
  });

  it("uses the key name and randomness for everything else, and skips stand-ins", () => {
    const random = "k8Jd93LmQp0zXv7Rt2Wb";
    expect(looksSecret("SESSION_SECRET", random, DEFAULTS)).toBeDefined();
    expect(looksSecret("PORT", random, DEFAULTS)).toBeUndefined();
    expect(looksSecret("API_KEY", "your-api-key-here", DEFAULTS)).toBeUndefined();
    expect(looksSecret("API_KEY", "changeme", DEFAULTS)).toBeUndefined();
    expect(looksSecret("API_KEY", "aaaaaaaaaaaaaaaaaaaa", DEFAULTS)).toBeUndefined();
    expect(looksSecret("API_KEY", "", DEFAULTS)).toBeUndefined();
  });

  it("follows the settings", () => {
    const random = "k8Jd93LmQp0zXv7Rt2Wb";
    expect(
      looksSecret("SESSION_SECRET", random, { ...DEFAULTS, minSecretLength: 40 }),
    ).toBeUndefined();
    expect(
      looksSecret("SESSION_SECRET", random, { ...DEFAULTS, secretWords: ["nothing"] }),
    ).toBeUndefined();
    expect(
      looksSecret("SESSION_SECRET", random, { ...DEFAULTS, minEntropyTenths: 60 }),
    ).toBeUndefined();
  });
});

describe("masking", () => {
  it("never returns the value, and shows edges only for long ones", () => {
    expect(mask("hunter2hunter2", "none", 8)).toBe("****");
    expect(mask("hunter2hunter2", "length", 8)).toBe("14 chars");
    expect(mask("hunter2hunter2", "edges", 8)).toBe("h…2 (14 chars)");
    expect(mask("short", "edges", 8)).toBe("5 chars");
    expect(mask("", "none", 8)).toBe("(empty)");
  });
});
