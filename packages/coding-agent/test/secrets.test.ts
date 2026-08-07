import { describe, expect, it } from "vitest";
import {
  entropy,
  isSecretFile,
  looksSecret,
  maskContent,
  maskValue,
  parseDotenv,
} from "../src/core/secrets.ts";

describe("core/secrets", () => {
  it("detects secret files by name and path", () => {
    expect(isSecretFile("/repo/.env")).toBe(true);
    expect(isSecretFile("/repo/.env.local")).toBe(true);
    expect(isSecretFile("/home/u/.ssh/id_rsa")).toBe(true);
    expect(isSecretFile("/certs/server.pem")).toBe(true);
    expect(isSecretFile("/home/u/.aws/credentials")).toBe(true);
    expect(isSecretFile("/repo/gcp-service-account-prod.json")).toBe(true);
    // A remote url in .git/config routinely carries a token.
    expect(isSecretFile("/repo/.git/config")).toBe(true);
    expect(isSecretFile("/repo/src/index.ts")).toBe(false);
    expect(isSecretFile("/repo/README.md")).toBe(false);
    expect(isSecretFile("/repo/config")).toBe(false);
  });

  it("masks values shape-preserving, deterministic, never identity", () => {
    const real = "gh334-34-343";
    const fake = maskValue(real);
    expect(fake).not.toBe(real);
    expect(fake).toBe(maskValue(real));
    expect(fake.length).toBe(real.length);
    expect(fake[5]).toBe("-");
    expect(fake[8]).toBe("-");
    expect(fake).toMatch(/^[a-z]{2}[0-9]{3}-[0-9]{2}-[0-9]{3}$/);
    expect(maskValue("other-secret-1")).not.toBe(maskValue("other-secret-2"));
  });

  it("masks .env content: keys intact, values faked, map returned", () => {
    const env = [
      "# comment",
      "GOOGLE_API_KEY=AIzaSyA1234567890abcdefghijklmnopqrstu",
      "DB_PASSWORD=hunter2hunter2",
      "SAFE_FLAG=true",
      "EMPTY_TOKEN=",
    ].join("\n");
    const { masked, map } = maskContent(env);
    expect(masked).toContain("GOOGLE_API_KEY=");
    expect(masked).toContain("DB_PASSWORD=");
    expect(masked).not.toContain("AIzaSyA1234567890abcdefghijklmnopqrstu");
    expect(masked).not.toContain("hunter2hunter2");
    expect(masked).toContain("SAFE_FLAG=true");
    expect(masked).toContain("EMPTY_TOKEN=");
    const fakes = [...map.keys()];
    expect(fakes.length).toBe(2);
    for (const [fake, real] of map) {
      expect(masked).toContain(fake);
      expect(masked).not.toContain(real);
    }
  });

  it("same real value always masks to the same fake", () => {
    const a = maskContent("API_KEY=sk-abcdef1234567890abcdef");
    const b = maskContent("MY_TOKEN=sk-abcdef1234567890abcdef");
    const fakeA = [...a.map.keys()][0];
    const fakeB = [...b.map.keys()][0];
    expect(fakeA).toBe(fakeB);
  });

  it("masks bare secret-shaped tokens outside assignments", () => {
    const text = "auth header uses eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.abc123def456 here";
    const { masked, map } = maskContent(text);
    expect(masked).not.toContain("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.abc123def456");
    expect(map.size).toBe(1);
  });

  it("leaves placeholders and non-secret assignments alone", () => {
    const text = "API_KEY=${REAL_KEY}\nPASSWORD=<your-password>\nPORT=8080";
    const { masked, map } = maskContent(text);
    expect(masked).toBe(text);
    expect(map.size).toBe(0);
  });

  it("does not treat a bare 'key'/'auth'/'access' substring as secret-shaped", () => {
    const text = [
      "labelKey: 'archiving.archiveRules.jobTypes.ARCHIVE',",
      "sortKey: 'createdAt',",
      "authorName: 'Jarod Schupp',",
      "accessibility: 'enabled',",
    ].join("\n");
    const { masked, map } = maskContent(text);
    expect(masked).toBe(text);
    expect(map.size).toBe(0);
  });

  it("still masks true compound secret keys", () => {
    const text = [
      "apiKey: 'sk-abcdef1234567890abcdef',",
      "API_KEY=sk-abcdef1234567890abcdef",
      "accessToken: 'ghp_abcdef1234567890abcd',",
    ].join("\n");
    const { masked } = maskContent(text);
    expect(masked).not.toContain("sk-abcdef1234567890abcdef");
    expect(masked).not.toContain("ghp_abcdef1234567890abcd");
  });

  it("computes entropy and flags secret-looking strings", () => {
    expect(entropy("aaaa")).toBe(0);
    expect(looksSecret("password")).toBe(false);
    expect(looksSecret("sk-abcdef1234567890abcdef")).toBe(true);
    expect(looksSecret("aK9x2Lp0qR7mW3zT1v")).toBe(true);
  });

  it("parses dotenv content for real exec-time env injection", () => {
    const env = parseDotenv(
      [
        "FOO=bar",
        'export QUOTED="hello world"',
        "SINGLE='v'",
        "# skip",
        "BAD LINE",
        "TRAIL=x # comment",
      ].join("\n"),
    );
    expect(env).toEqual({ FOO: "bar", QUOTED: "hello world", SINGLE: "v", TRAIL: "x" });
  });
});
