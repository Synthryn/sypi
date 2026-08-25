import { describe, expect, it } from "vitest";
import {
  createRuntimeSqliteFactory,
  SqliteBindError,
  SqliteIntegerRangeError,
  SqliteTransactionError,
  type RuntimeSqliteDatabase,
  type RuntimeSqliteStatement,
  type RuntimeSqliteValue,
} from "../src/runtime-adapter.ts";

class FakeStatement implements RuntimeSqliteStatement {
  readonly calls: RuntimeSqliteValue[][] = [];
  changes: number | bigint = 2;
  lastInsertRowid: number | bigint = 7n;

  run(...params: readonly RuntimeSqliteValue[]): {
    readonly changes: number | bigint;
    readonly lastInsertRowid: number | bigint;
  } {
    this.calls.push([...params]);
    return { changes: this.changes, lastInsertRowid: this.lastInsertRowid };
  }

  get(...params: readonly RuntimeSqliteValue[]): Record<string, unknown> | undefined {
    this.calls.push([...params]);
    return { value: params[0] };
  }

  all(...params: readonly RuntimeSqliteValue[]): Record<string, unknown>[] {
    this.calls.push([...params]);
    return [{ value: params[0] }];
  }
}

class FakeDatabase implements RuntimeSqliteDatabase {
  readonly executions: string[] = [];
  readonly preparations: string[] = [];
  readonly statement = new FakeStatement();
  closed = false;
  rollbackFailure: Error | undefined;

  prepare(sql: string): RuntimeSqliteStatement {
    this.preparations.push(sql);
    return this.statement;
  }

  exec(sql: string): void {
    const statement = sql.trim();
    this.executions.push(statement);
    if (statement === "rollback" && this.rollbackFailure !== undefined) {
      throw this.rollbackFailure;
    }
  }

  close(): void {
    this.closed = true;
  }
}

function setup(): {
  readonly database: FakeDatabase;
  readonly openPath: () => string | undefined;
  readonly factory: ReturnType<typeof createRuntimeSqliteFactory>;
} {
  const database = new FakeDatabase();
  let openedPath: string | undefined;
  const factory = createRuntimeSqliteFactory(async (path) => {
    openedPath = path;
    return database;
  });
  return { database, openPath: () => openedPath, factory };
}

describe("runtime sqlite storage adapter", () => {
  it("opens the selected driver and splits multi-statement scripts safely", async () => {
    const { database, factory, openPath } = setup();
    const adapted = await factory.open("sessions.sqlite");
    await adapted.exec(`
      -- comment; not a boundary
      CREATE TABLE a(value TEXT);
      INSERT INTO a(value) VALUES ('semi;colon');
      /* block; comment */
      CREATE TABLE b(value TEXT);
    `);

    expect(openPath()).toBe("sessions.sqlite");
    expect(database.executions).toEqual([
      "-- comment; not a boundary\n      CREATE TABLE a(value TEXT)",
      "INSERT INTO a(value) VALUES ('semi;colon')",
      "/* block; comment */\n      CREATE TABLE b(value TEXT)",
    ]);
  });

  it("normalizes run results and refuses unsupported bind values", async () => {
    const { database, factory } = setup();
    const statement = (await factory.open("sessions.sqlite")).prepare("INSERT");

    await expect(statement.run("session", 4n)).resolves.toEqual({
      changes: 2,
      lastInsertRowid: 7,
    });
    expect(database.statement.calls).toEqual([["session", 4n]]);
    await expect(statement.run({ id: "session" })).rejects.toThrow(SqliteBindError);
    await expect(statement.run(undefined)).rejects.toThrow(/parameter 1 is undefined/u);
  });

  it("rejects runtime integers that cannot be represented without precision loss", async () => {
    const { database, factory } = setup();
    const statement = (await factory.open("sessions.sqlite")).prepare("INSERT");
    database.statement.lastInsertRowid = BigInt(Number.MAX_SAFE_INTEGER) + 1n;

    await expect(statement.run()).rejects.toThrow(SqliteIntegerRangeError);

    database.statement.lastInsertRowid = 1n;
    database.statement.changes = Number.MAX_SAFE_INTEGER + 1;
    await expect(statement.run()).rejects.toThrow(
      /SQLite changes is outside the safe integer range/u,
    );
  });

  it("reuses prepared statements by SQL text", async () => {
    const { database, factory } = setup();
    const adapted = await factory.open("sessions.sqlite");

    expect(adapted.prepare("SELECT value")).toBe(adapted.prepare("SELECT value"));
    expect(adapted.prepare("SELECT other")).not.toBe(adapted.prepare("SELECT value"));
    expect(database.preparations).toEqual(["SELECT value", "SELECT other"]);
  });

  it("bounds the prepared statement cache", async () => {
    const { database, factory } = setup();
    const adapted = await factory.open("sessions.sqlite");

    for (let index = 0; index < 65; index += 1) adapted.prepare(`SELECT ${index}`);
    adapted.prepare("SELECT 0");
    expect(database.preparations).toHaveLength(66);
  });

  it("commits successful work and rolls failed work back", async () => {
    const { database, factory } = setup();
    const adapted = await factory.open("sessions.sqlite");

    await expect(adapted.transaction(async () => "committed")).resolves.toBe("committed");
    const failure = new Error("write failed");
    await expect(
      adapted.transaction(async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(database.executions).toEqual([
      "begin immediate",
      "commit",
      "begin immediate",
      "rollback",
    ]);
  });

  it("retains both the transaction and rollback failures", async () => {
    const { database, factory } = setup();
    const adapted = await factory.open("sessions.sqlite");
    const failure = new Error("write failed");
    const rollbackFailure = new Error("rollback failed");
    database.rollbackFailure = rollbackFailure;

    let caught: unknown;
    try {
      await adapted.transaction(async () => {
        throw failure;
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SqliteTransactionError);
    if (!(caught instanceof SqliteTransactionError)) throw new Error("expected rollback failure");
    expect(caught.transactionError).toBe(failure);
    expect(caught.cause).toBe(rollbackFailure);
  });

  it("closes the selected runtime handle", async () => {
    const { database, factory } = setup();
    await (await factory.open("sessions.sqlite")).close();
    expect(database.closed).toBe(true);
  });
});
