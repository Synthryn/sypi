import { describe, expect, it } from "vitest";
import { compilePatterns } from "../../../../packages/runtime/src/redaction/patterns.ts";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";

describe("compilePatterns", () => {
  it("refuses patterns that backtrack catastrophically and keeps ordinary ones", () => {
    const risky = ["(a+)+$", "(\\w*\\s?)*x", "(?:ab+){2,}", "(x)\\1", "((ab)*c)+"];
    const safe = [
      "tok_[a-z0-9]{12}",
      "(?:ghp|gho)_[A-Za-z0-9]{36}",
      "[(+*]secret",
      "(?<k>key)=\\w+",
    ];
    const { patterns, invalid } = compilePatterns([...risky, ...safe]);
    expect(invalid).toEqual(risky);
    expect(patterns.map((pattern) => pattern.pattern.source)).toEqual(safe);
  });

  it("a refused pattern is left out, so an adversarial line cannot stall redaction", () => {
    const { patterns } = compilePatterns(["(a+)+$", "tok_[a-z]{4}"]);
    const line = `${"a".repeat(40)}! tok_abcd`;
    const masked = patterns.reduce((text, { pattern }) => text.replace(pattern, "***"), line);
    expect(masked.endsWith("***")).toBe(true);
  });
});

const redact = (text: string) => new Redactor().text("transcript", text);
const a = (length: number) => "a1B2c3D4".repeat(10).slice(0, length);

describe("further credential formats", () => {
  it.each([
    [`AGE-SECRET-KEY-1${"Q7".repeat(29)}`, "Q7Q7"],
    [`https://hooks.slack.com/services/T0AAAAAA/B0AAAAAA/${a(24)}`, a(24)],
    [`pypi-${a(48)}`, a(48)],
    [`123456789:AA${a(33)}`, a(33)],
    [`clientSecret: "${a(20)}"`, a(20)],
    [`DB_PASS=${a(16)}`, a(16)],
    [`redis://:${a(16)}@cache:6379`, a(16)],
    [`curl -u admin:${a(16)} https://example.test`, a(16)],
    [`Set-Cookie: session=${a(32)}; Path=/`, a(32)],
    [`machine example.test login me password ${a(12)}`, a(12)],
  ])("masks %s", (line, secret) => {
    expect(redact(line)).not.toContain(secret);
  });

  it.each([
    "const secretStore = options.account2.store;",
    "password?: Buffer",
    "readonly accessToken: AccessToken2Provider.Value;",
    "Cookie: the parser reads this header",
    "maxTokens: 128000,",
  ])("leaves %s alone", (line) => {
    expect(redact(line)).toBe(line);
  });
});
