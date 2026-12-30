import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS, pick, PRODUCTION } from "../src/config.ts";

const sqlite = { id: "a", kind: "sqlite", path: "a.db" };
const problem = (value: unknown) => {
  try {
    configuration(value);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
};

describe("package settings", () => {
  it("take the connections typed as one line of JSON in the settings form", () => {
    expect(configuration({ connections: JSON.stringify([sqlite]) }).connections).toHaveLength(1);
    expect(configuration({ connections: "  " }).connections).toEqual([]);
    expect(problem({ connections: "[{" })).toMatch(/JSON list/u);
  });

  it("default to no connections and the documented limits", () => {
    expect(configuration(null)).toEqual(DEFAULTS);
    expect(configuration({})).toEqual(DEFAULTS);
  });

  it("take every choice as a setting", () => {
    const config = configuration({
      connections: [
        sqlite,
        {
          id: "b",
          kind: "postgres",
          host: "h",
          port: 5432,
          database: "d",
          user: "u",
          passwordFile: "~/.pw",
          readOnly: true,
          ssl: "require",
        },
      ],
      defaultConnection: "b",
      rows: 7,
      cellChars: 30,
      outputChars: 5000,
      timeoutSeconds: 9,
      maxOutputBytes: 20000,
      nullText: "∅",
      tablesShown: 3,
      previewRows: 2,
      panelRows: 6,
      psql: "/opt/pg/psql",
      mysql: "/opt/my/mysql",
    });
    expect(config).toMatchObject({
      rows: 7,
      cellChars: 30,
      outputChars: 5000,
      timeoutSeconds: 9,
      maxOutputBytes: 20000,
      nullText: "∅",
      tablesShown: 3,
      previewRows: 2,
      panelRows: 6,
      psql: "/opt/pg/psql",
      mysql: "/opt/my/mysql",
      defaultConnection: "b",
    });
    expect(config.connections[1]).toMatchObject({
      host: "h",
      port: 5432,
      readOnly: true,
      ssl: "require",
      passwordFile: "~/.pw",
    });
  });

  it("refuse what would be unsafe or meaningless", () => {
    expect(problem({ rows: 0 })).toContain("rows must be a whole number from 1 to 200");
    expect(problem({ cellChars: 301 })).toContain("cellChars");
    expect(problem({ timeoutSeconds: 1.5 })).toContain("timeoutSeconds");
    expect(problem({ nullText: "x".repeat(17) })).toContain("nullText");
    expect(problem({ unknown: 1 })).toContain("unknown unknown");
    expect(problem({ connections: [{ id: "a", kind: "oracle" }] })).toContain("kind is one of");
    expect(problem({ connections: [{ id: "a", kind: "sqlite" }] })).toContain("needs a path");
    expect(problem({ connections: [sqlite, sqlite] })).toContain("unique");
    expect(problem({ connections: [{ id: "a b", kind: "sqlite", path: "x" }] })).toContain(
      "id must be",
    );
    expect(problem({ connections: [{ ...sqlite, extra: 1 }] })).toContain("unknown extra");
    expect(problem({ connections: [sqlite], defaultConnection: "zzz" })).toContain(
      "not one of the connections",
    );
  });

  it("do not let a name carry a client option or a connection string", () => {
    const pg = { id: "p", kind: "postgres" };
    expect(problem({ connections: [{ ...pg, database: "postgresql://u:pw@h/d" }] })).toContain(
      "database",
    );
    expect(problem({ connections: [{ ...pg, database: "d host=evil" }] })).toContain("database");
    expect(problem({ connections: [{ ...pg, host: "h h" }] })).toContain("host");
    expect(problem({ connections: [{ ...pg, user: "u;x" }] })).toContain("user");
    expect(problem({ connections: [{ ...pg, port: 0 }] })).toContain("port");
    expect(problem({ connections: [{ ...pg, passwordFile: "relative.pw" }] })).toContain(
      "passwordFile",
    );
    expect(problem({ connections: [{ ...pg, ssl: "maybe" }] })).toContain("ssl is one of");
    expect(problem({ psql: "psql --evil" })).toContain("psql");
  });
});

describe("choosing a connection", () => {
  const two = configuration({ connections: [sqlite, { ...sqlite, id: "b" }] });
  it("takes the named one, else the default, else the only one", () => {
    expect(pick(two, "b").id).toBe("b");
    expect(pick(configuration({ connections: [sqlite] }), undefined).id).toBe("a");
    expect(pick({ ...two, defaultConnection: "b" }, undefined).id).toBe("b");
  });
  it("asks the caller to name one when there are several", () => {
    expect(() => pick(two, undefined)).toThrow("Name a connection: a, b.");
    expect(() => pick(two, "c")).toThrow('No connection "c"');
    expect(() => pick(configuration(null), undefined)).toThrow("No database is connected");
  });
});

it.each(["canon-prod", "canon_production", "lebanon-prod", "cannon-prod-eu", "anon-prod"])(
  'counts %s as production: "non" there ends another word',
  (name) => expect(PRODUCTION.test(name)).toBe(true),
);
it.each(["nonprod", "non-prod", "non_prod", "my-nonprod-eu"])(
  "counts %s as not production",
  (name) => expect(PRODUCTION.test(name)).toBe(false),
);
