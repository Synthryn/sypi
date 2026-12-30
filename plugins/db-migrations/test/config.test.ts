import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";
import { envValue, hostOf, productionReason } from "../src/guard.ts";

const reason = (url: string, over = {}) => productionReason(url, { ...DEFAULTS, ...over });
describe("configuration", () => {
  it("uses the defaults and takes every kind of setting", () => {
    expect(configuration(null)).toEqual(DEFAULTS);
    expect(
      configuration({
        tool: "goose",
        guard: "off",
        rowsShown: 3,
        applyLabel: "Go",
        appliedTone: "info",
        envFiles: [".env.prod"],
        productionPatterns: ["live"],
        directory: "db/m/",
        urlVariable: "DB_URL",
        hostJobs: false,
      }),
    ).toMatchObject({
      tool: "goose",
      guard: "off",
      rowsShown: 3,
      applyLabel: "Go",
      appliedTone: "info",
      envFiles: [".env.prod"],
      productionPatterns: ["live"],
      directory: "db/m",
      urlVariable: "DB_URL",
      hostJobs: false,
    });
  });

  it.each([
    [{ tool: "mongo" }, "tool must be one of"],
    [{ guard: "maybe" }, "guard must be one of"],
    [{ rowsShown: 0 }, "rowsShown must be a whole number from 1 to 12"],
    [{ applyLabel: "" }, "applyLabel must be text"],
    [{ directory: "../etc" }, "directory must be a workspace-relative folder"],
    [{ directory: "/etc" }, "directory must be a workspace-relative folder"],
    [{ envFiles: ["/etc/passwd"] }, "envFiles entries must be workspace-relative"],
    [{ path: ["bin"] }, "path entries must be absolute folders"],
    [{ urlVariable: "A B" }, "urlVariable must be an environment variable name"],
    [{ hostJobs: "yes" }, "hostJobs must be true or false"],
    [{ unknown: 1 }, "unknown unknown"],
  ])("refuses %j", (input, message) => {
    expect(() => configuration(input)).toThrow(message);
  });
});

describe("production guard", () => {
  it("reads KEY=value lines the way env files write them", () => {
    const text = `# c\nOTHER=1\nexport DATABASE_URL = "postgres://a:b@h/d" # note\nEMPTY=\n`;
    expect(envValue(text, "DATABASE_URL")).toBe("postgres://a:b@h/d");
    expect(envValue("DATABASE_URL='x y'", "DATABASE_URL")).toBe("x y");
    expect(envValue("DATABASE_URL=plain # c", "DATABASE_URL")).toBe("plain");
    expect(envValue(text, "EMPTY")).toBeUndefined();
    expect(envValue(text, "MISSING")).toBeUndefined();
  });

  it.each([
    ["postgres://u:p@localhost:5432/app", "localhost"],
    ["postgres://u:p@127.0.0.1/app", "127.0.0.1"],
    ["mysql://root@db/app", "db"],
    ["postgres://u:p@[::1]:5432/app", "[::1]"],
    ["sqlite:./dev.db", ""],
    ["postgres://u:p@db.example.com/app", "db.example.com"],
  ])("finds the host of %s", (url, host) => {
    expect(hostOf(url)).toBe(host);
  });

  it("tells production from local, by pattern and by host", () => {
    expect(reason("postgres://u:p@localhost/app")).toBe("");
    expect(reason("postgres://u:p@db/app")).toBe("");
    expect(reason("sqlite:./dev.db")).toBe("");
    expect(reason("postgres://u:p@host.docker.internal/app")).toBe("");
    expect(reason("postgres://u:p@localhost/PRODUCTION")).toContain('contains "PRODUCTION"');
    expect(reason("postgres://u:p@db.rds.amazonaws.com/app")).toContain("not this machine");
    expect(reason("postgres://u:p@db.rds.amazonaws.com/app", { remoteIsProduction: false })).toBe(
      "",
    );
    expect(reason("postgres://u:p@localhost/qa", { productionPatterns: ["qa"] })).toContain('"qa"');
    for (const name of ["live-eu", "prd-eu-1", "eu-prod"])
      expect(reason(`postgres://u:p@localhost/${name}`)).not.toBe("");
    expect(reason("postgres://u:p@localhost/nonprod-dev")).toBe("");
    expect(reason("postgres://u:p@localhost/delivery")).toBe("");
    expect(reason("postgres://u:p@db.internal/app")).toContain("not this machine");
  });
});

it.each(["canon-prod", "canon_production", "lebanon-prod", "cannon-prod-eu", "anon-prod"])(
  'counts %s as production: "non" there ends another word',
  (name) =>
    expect(productionReason(`postgres://u:p@localhost/${name}`, DEFAULTS) !== "").toBe(true),
);
it.each(["nonprod", "non-prod", "non_prod", "my-nonprod-eu"])(
  "counts %s as not production",
  (name) =>
    expect(productionReason(`postgres://u:p@localhost/${name}`, DEFAULTS) !== "").toBe(false),
);
