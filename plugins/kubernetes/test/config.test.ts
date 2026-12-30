import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS, isProtected } from "../src/config.ts";

describe("settings", () => {
  it("default when none are given and merge what is", () => {
    expect(configuration(null)).toEqual(DEFAULTS);
    expect(configuration({ rows: 7, statusFormat: "k8s {context}" })).toMatchObject({
      rows: 7,
      statusFormat: "k8s {context}",
      timeoutSeconds: DEFAULTS.timeoutSeconds,
    });
  });

  it.each([
    [{ colour: "red" }, "unknown colour"],
    [{ rows: 0 }, "rows must be a whole number from 1 to 200"],
    [{ logLines: 9999 }, "logLines must be a whole number"],
    [{ statusSegment: "yes" }, "statusSegment must be true or false"],
    [{ protectedMutations: "sometimes" }, "protectedMutations is one of call, never, allow"],
    [{ protectedContexts: "(" }, "protectedContexts must be a valid regular expression"],
    [{ context: "--all-namespaces" }, "context must be a context name"],
    [{ namespace: "Not A Namespace" }, "namespace must be a namespace name"],
    [{ kubectl: "kube ctl" }, "kubectl must be a program name or path"],
  ])("refuses %j", (value, message) => {
    expect(() => configuration(value)).toThrow(message);
  });

  it("protects contexts by a case-insensitive pattern, and none when it is empty", () => {
    const config = configuration({});
    expect(isProtected(config, "gke_acme_PROD-eu")).toBe(true);
    expect(isProtected(config, "dev")).toBe(false);
    expect(isProtected(configuration({ protectedContexts: "^live-|stage" }), "stage-1")).toBe(true);
    expect(isProtected(configuration({ protectedContexts: "" }), "prod")).toBe(false);
  });
});

describe("the default production pattern", () => {
  const pattern = new RegExp(DEFAULTS.protectedContexts, "iu");
  it.each(["prodeu", "prodblue", "app-prd", "eu-live", "production", "product-dev", "reproduce"])(
    "matches %s",
    (name) => {
      expect(pattern.test(name)).toBe(true);
    },
  );
  it.each(["delivery", "nonprod", "non-prod-eu", "dev", "staging"])("leaves %s alone", (name) => {
    expect(pattern.test(name)).toBe(false);
  });
});

it.each(["canon-prod", "canon_production", "lebanon-prod", "cannon-prod-eu", "anon-prod"])(
  'counts %s as production: "non" there ends another word',
  (name) => expect(new RegExp(DEFAULTS.protectedContexts, "iu").test(name)).toBe(true),
);
it.each(["nonprod", "non-prod", "non_prod", "my-nonprod-eu"])(
  "counts %s as not production",
  (name) => expect(new RegExp(DEFAULTS.protectedContexts, "iu").test(name)).toBe(false),
);
