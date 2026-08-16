import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  livePostgresRunner as sourcePostgresRunner,
  liveRunner as sourceMysqlRunner,
  type QueryOptions,
  type Runner,
} from "./src/db.ts";

type Call = {
  readonly method: string;
  readonly sql: string;
  readonly values?: readonly unknown[];
};

const mysql = vi.hoisted(() => {
  const calls: Call[] = [];
  const query = async (sql: string, values?: readonly unknown[]): Promise<[unknown, unknown]> => {
    calls.push({ method: "query", sql, values });
    return [[], []];
  };
  const execute = async (sql: string, values: readonly number[]): Promise<[unknown, unknown]> => {
    calls.push({ method: "execute", sql, values });
    return [[], []];
  };
  const connection = {
    query,
    execute,
    end: async (): Promise<void> => undefined,
    destroy: (): void => undefined,
  };
  return {
    calls,
    createConnection: async () => connection,
  };
});

vi.mock("mysql2/promise", () => ({
  default: { createConnection: mysql.createConnection },
  createConnection: mysql.createConnection,
}));

const postgres = vi.hoisted(() => {
  const calls: Array<{ readonly text: string; readonly values?: readonly unknown[] }> = [];
  class Cursor {
    readonly text: string;

    constructor(text: string) {
      this.text = text;
    }

    read(
      _rowCount: number,
      callback: (
        error: Error | null,
        rows: unknown[],
        result: { readonly fields: readonly unknown[] },
      ) => void,
    ): void {
      callback(null, [], { fields: [] });
    }

    async close(): Promise<void> {}
  }
  class Client {
    async connect(): Promise<void> {}

    query(textOrCursor: string | Cursor, values?: readonly unknown[]): Promise<unknown> | Cursor {
      if (textOrCursor instanceof Cursor) return textOrCursor;
      calls.push({ text: textOrCursor, values });
      return Promise.resolve();
    }

    async end(): Promise<void> {}
  }
  return { calls, Client, Cursor };
});

vi.mock("pg", () => ({ default: { Client: postgres.Client } }));
vi.mock("pg-cursor", () => ({ default: postgres.Cursor }));

type RuntimeDb = {
  readonly livePostgresRunner: Runner;
  readonly liveRunner: Runner;
};

const runtimeDb = (await import(new URL("./runtime/db.js", import.meta.url).href)) as RuntimeDb;
const { livePostgresRunner: runtimePostgresRunner, liveRunner: runtimeMysqlRunner } = runtimeDb;

const CONNECTION = { host: "localhost", port: 3306, user: "reader" };
const HOSTILE_OPTIONS = {
  rowLimit: "1000; DROP TABLE secrets;--",
  timeoutMs: "30000'; DROP TABLE secrets;--",
} as unknown as QueryOptions;

function setupCalls(): readonly Call[] {
  return mysql.calls.filter(({ method }) => method === "execute");
}

async function checkMysqlRunner(runner: Runner): Promise<void> {
  mysql.calls.length = 0;
  await runner(CONNECTION, "password", "SELECT 1", HOSTILE_OPTIONS);
  expect(setupCalls()).toEqual([
    { method: "execute", sql: "SET SESSION sql_select_limit = ?", values: [1000] },
    { method: "execute", sql: "SET SESSION max_execution_time = ?", values: [30_000] },
  ]);
}

async function checkPostgresRunner(runner: Runner): Promise<void> {
  postgres.calls.length = 0;
  await runner(CONNECTION, "password", "SELECT 1", HOSTILE_OPTIONS);
  expect(postgres.calls).toContainEqual({
    text: "SELECT set_config('statement_timeout', $1, false)",
    values: ["30000"],
  });
}

describe("database setup parameterization", () => {
  beforeEach(() => {
    mysql.calls.length = 0;
    postgres.calls.length = 0;
  });

  it("binds clamped MySQL setup limits in source and runtime", async () => {
    await checkMysqlRunner(sourceMysqlRunner);
    await checkMysqlRunner(runtimeMysqlRunner);
    expect(setupCalls()).toHaveLength(2);
  });

  it("binds the clamped Postgres timeout in source and runtime", async () => {
    await checkPostgresRunner(sourcePostgresRunner);
    await checkPostgresRunner(runtimePostgresRunner);
    expect(postgres.calls[0]?.text).toBe("SELECT set_config('statement_timeout', $1, false)");
  });
});
