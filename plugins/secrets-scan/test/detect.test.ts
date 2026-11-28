import { describe, expect, it } from "vitest";
import { DEFAULTS, configuration } from "../src/config.ts";
import { detect, type Line } from "../src/detect.ts";
import { EVERY_SECRET, leaky, PLANTED } from "./fixtures.ts";

const lines = (text: string): Line[] => text.split("\n").map((t, at) => ({ n: at + 1, text: t }));
const found = (text: string, config = DEFAULTS) => detect("a.ts", lines(text), config);
const rules = (text: string, config = DEFAULTS) => found(text, config).map((f) => f.rule);

describe("detect", () => {
  it("recognises every planted provider secret and the random-looking one", () => {
    expect(new Set(rules(leaky()))).toEqual(
      new Set([
        "aws-access-key",
        "github-token",
        "stripe-live-key",
        "slack-token",
        "google-api-key",
        "connection-string",
        "generic-secret",
        "private-key",
      ]),
    );
  });

  it("reports the right line and masks every finding without a character of the secret", () => {
    const all = found(leaky());
    expect(all.find((f) => f.rule === "aws-access-key")?.line).toBe(1);
    expect(all.find((f) => f.rule === "private-key")?.line).toBe(8);
    const shown = JSON.stringify(all);
    for (const piece of EVERY_SECRET) expect(shown).not.toContain(piece);
    expect(all.find((f) => f.rule === "aws-access-key")?.masked).toBe(
      "AWS access key id ****** (20 chars)",
    );
  });

  it("showLength off drops the length", () => {
    const config = configuration({ showLength: false });
    expect(found(`KEY=${PLANTED["aws-access-key"]}`, config)[0]?.masked).toBe(
      "AWS access key id ******",
    );
  });

  it("leaves stand-ins, plain words and a bare key header alone", () => {
    const text = [
      "API_TOKEN=changeme",
      "API_TOKEN=your-token-here",
      "SECRET_KEY=${SECRET_KEY}",
      "password = hunter2hunter2hunter2hunter2",
      "const password = processEnvironmentPasswordValue",
      "postgres://user:${DB_PASSWORD}@host/db",
      ["-----BEGIN RSA PRIVATE", " KEY-----"].join(""),
      "AUTH_TOKEN=aaaaaaaaaaaaaaaaaaaaaaaa",
    ].join("\n");
    expect(rules(text)).toEqual([]);
  });

  it("the same secret has the same fingerprint everywhere, a different place a different id", () => {
    const [a] = detect("a.ts", lines(`K=${PLANTED["github-token"]}`), DEFAULTS);
    const [b] = detect("b.ts", lines(`\n\nK=${PLANTED["github-token"]}`), DEFAULTS);
    expect(a?.fingerprint).toBe(b?.fingerprint);
    expect(a?.id).not.toBe(b?.id);
  });
});

describe("detect settings", () => {
  it("disabledRules silences a rule and nothing else", () => {
    const config = configuration({ disabledRules: ["github-token"] });
    const out = rules(leaky(), config);
    expect(out).not.toContain("github-token");
    expect(out).toContain("aws-access-key");
  });

  it("minSeverity hides what is below it", () => {
    const test = `K=${["sk_test", "_", "4eC39HqLyjWDarjtT1zdp7dc"].join("")}`;
    expect(rules(test)).toEqual(["stripe-test-key"]);
    expect(rules(test, configuration({ minSeverity: "medium" }))).toEqual([]);
  });

  it("entropyChecks and minSecretLength decide the random-looking ones", () => {
    const text = `SESSION_SECRET=${PLANTED["generic-secret"]}`;
    expect(rules(text)).toEqual(["generic-secret"]);
    expect(rules(text, configuration({ entropyChecks: false }))).toEqual([]);
    expect(rules(text, configuration({ minSecretLength: 40 }))).toEqual([]);
    expect(rules(text, configuration({ minEntropyTenths: 60 }))).toEqual([]);
  });

  it("secretWords decides which key names count", () => {
    const text = `WIDGET=${PLANTED["generic-secret"]}`;
    expect(rules(text)).toEqual([]);
    expect(rules(text, configuration({ secretWords: ["widget"] }))).toEqual(["generic-secret"]);
  });

  it("maxLineLength skips minified lines", () => {
    const text = `${"x".repeat(300)} ${PLANTED["aws-access-key"]}`;
    expect(rules(text)).toEqual(["aws-access-key"]);
    expect(rules(text, configuration({ maxLineLength: 200 }))).toEqual([]);
  });
});
