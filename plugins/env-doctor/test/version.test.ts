import { describe, expect, it } from "vitest";
import { installVersion, parseInstalled, parseWant, satisfies } from "../src/version.ts";

const ok = (want: string, installed: string, dialect: "npm" | "pep" = "npm") => {
  const parsed = parseWant(want, dialect);
  if (!parsed) throw new Error(`unreadable ${want}`);
  return satisfies(parsed, installed.split(".").map(Number));
};

describe("what a project asks for", () => {
  it("a bare version is a prefix: 20 is any 20.x, 20.11.1 only itself", () => {
    expect(ok("v20", "20.11.1")).toBe(true);
    expect(ok("20", "18.19.0")).toBe(false);
    expect(ok("20.11", "20.12.0")).toBe(false);
    expect(ok("20.11.1", "20.11.2")).toBe(false);
    expect(ok("20.x", "20.5.0")).toBe(true);
  });

  it("understands engines ranges: carets, tildes, unions, hyphens", () => {
    expect(ok("^20.11.0", "20.12.1")).toBe(true);
    expect(ok("^20.11.0", "21.0.0")).toBe(false);
    expect(ok("^0.2.3", "0.2.9")).toBe(true);
    expect(ok("^0.2.3", "0.3.0")).toBe(false);
    expect(ok("~1.2.3", "1.2.9")).toBe(true);
    expect(ok("~1.2.3", "1.3.0")).toBe(false);
    expect(ok(">=18 <23", "22.4.0")).toBe(true);
    expect(ok(">=18 <23", "23.0.0")).toBe(false);
    expect(ok("^16 || ^18 || >=20.9", "20.9.0")).toBe(true);
    expect(ok("^16 || ^18 || >=20.9", "19.0.0")).toBe(false);
    expect(ok("18 - 20", "20.4.0")).toBe(true);
    expect(ok(">= 18.0.0", "17.9.9")).toBe(false);
    expect(ok(">1.2", "1.2.9")).toBe(false);
    expect(ok("<=1.2", "1.2.9")).toBe(true);
  });

  it("understands requires-python specifiers", () => {
    expect(ok(">=3.9,<4", "3.12.1", "pep")).toBe(true);
    expect(ok(">=3.9,<3.12", "3.12.1", "pep")).toBe(false);
    expect(ok("~=3.10", "3.13.0", "pep")).toBe(true);
    expect(ok("~=3.10.2", "3.11.0", "pep")).toBe(false);
    expect(ok("==3.11.*", "3.11.7", "pep")).toBe(true);
    expect(ok("!=3.11.*", "3.11.7", "pep")).toBe(false);
  });

  it("symbolic names cannot be compared", () => {
    for (const word of ["lts/*", "lts/iron", "stable", "system", "nightly-2024-01-01"])
      expect(parseWant(word)).toBeUndefined();
    expect(satisfies(parseWant("*") ?? { raw: "", sets: [] }, [1])).toBe(true);
  });
});

describe("what a tool prints", () => {
  it("reads the version out of each tool's own wording", () => {
    expect(parseInstalled("v20.11.1\n", "node")).toEqual([20, 11, 1]);
    expect(parseInstalled("Python 3.12.1", "python")).toEqual([3, 12, 1]);
    expect(parseInstalled("rustc 1.75.0 (82e1608df 2023-12-21)", "rustc")).toEqual([1, 75, 0]);
    expect(parseInstalled("go version go1.22.1 darwin/arm64", "go")).toEqual([1, 22, 1]);
    expect(parseInstalled('openjdk version "17.0.9" 2023-10-17', "java")).toEqual([17, 0, 9]);
    expect(parseInstalled('java version "1.8.0_292"', "java")).toEqual([8, 0]);
    expect(parseInstalled("Docker version 24.0.7, build afdd53b", "docker")).toEqual([24, 0, 7]);
    expect(parseInstalled("9", "pnpm")).toEqual([9]);
    expect(parseInstalled("no digits", "x")).toBeUndefined();
  });

  it("installs the first number of a range", () => {
    expect(installVersion(">=18 <23")).toBe("18");
    expect(installVersion("v20.11.1")).toBe("20.11.1");
    expect(installVersion("lts/*")).toBe("latest");
    expect(installVersion("")).toBe("latest");
  });
});
