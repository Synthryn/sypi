import { afterEach, describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const SECRET = "Zq8vN3rT6yU1wE4xK9pL";
const files = () =>
  project(
    {
      ".env.example": "DATABASE_URL=\nAPI_TOKEN=\n",
      ".env": `DATABASE_URL=${SECRET}\nEXTRA=${SECRET}\nSESSION_SECRET=${SECRET}\nBAD LINE\n`,
    },
    [".env"],
  );

describe("env.check", () => {
  it("summarises every file with a count per finding kind", async () => {
    const out = await app(files()).check();
    expect(out.columns).toEqual([
      "file",
      "compared with",
      "keys",
      "missing",
      "extra",
      "empty",
      "duplicate",
      "malformed",
      "secret",
      "tracked",
    ]);
    expect(out.rows).toContainEqual([
      ".env",
      ".env.example",
      "3",
      "1",
      "2",
      "0",
      "0",
      "1",
      "1",
      "yes",
    ]);
    expect(out.rows).toContainEqual([
      ".env.example",
      "template",
      "2",
      "0",
      "0",
      "0",
      "0",
      "0",
      "0",
      "no",
    ]);
  });

  it("lists findings by kind with names and lines, and filters by file", async () => {
    const view = app(files());
    const secrets = await view.check({ kind: "secret" });
    expect(secrets.rows).toEqual([
      [
        ".env",
        "secret",
        "SESSION_SECRET",
        "3",
        "secret: secret-named key with a random-looking value in a tracked file",
      ],
    ]);
    const all = await view.check({ kind: "issues", file: ".env.example" });
    expect(all.count).toBe(0);
    expect((await view.check({ kind: "issues", limit: 2 })).truncated).toBe(true);
  });

  it("never returns a value, masked or not, whatever reveal says", async () => {
    for (const reveal of ["none", "length", "edges"]) {
      const view = app(files(), { reveal });
      const out = JSON.stringify([await view.check(), await view.check({ kind: "issues" })]);
      expect(out).not.toContain(SECRET);
      expect(out).not.toContain("20 chars");
      expect(out).not.toContain("Z…L");
      expect(out).not.toContain("****");
    }
  });

  it("is read-only: it publishes nothing and writes nothing", async () => {
    const view = app(files());
    await view.check({ kind: "issues" });
    expect(view.effects).toHaveLength(0);
  });

  it("refuses input it does not know", async () => {
    const view = app(files());
    await expect(view.check({ kind: "values" })).rejects.toThrow(/kind must be/u);
    await expect(view.check({ file: 3 })).rejects.toThrow(/file must be text/u);
    await expect(view.check({ other: 1 })).rejects.toThrow(/Invalid input/u);
    await expect(view.check({ limit: 0 })).rejects.toThrow(/limit/u);
  });

  it("toolRows caps the rows", async () => {
    const view = app(files(), { toolRows: 5 });
    expect((await view.check({ kind: "issues", limit: 100 })).rows.length).toBeLessThanOrEqual(5);
  });
});

describe("configuration", () => {
  it("accepts a valid object and refuses unknown or out-of-range settings", () => {
    expect(configuration({ reveal: "edges", rowsShown: 5 }).rowsShown).toBe(5);
    expect(() => configuration({ nope: 1 })).toThrow(/unknown nope/u);
    expect(() => configuration({ reveal: "all" })).toThrow(/reveal must be one of/u);
    expect(() => configuration({ rowsShown: 1.5 })).toThrow(/whole number/u);
    expect(() => configuration({ targetName: "config/.env" })).toThrow(/targetName/u);
    expect(() => configuration({ templateSuffixes: ["a b"] })).toThrow(/templateSuffixes/u);
    expect(() => configuration([])).toThrow(/expected an object/u);
  });
});
