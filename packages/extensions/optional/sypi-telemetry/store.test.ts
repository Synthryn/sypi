import { beforeEach, describe, expect, it, vi } from "vitest";

const sqlite = vi.hoisted(() => {
  const run = vi.fn<(...params: Array<string | number | null>) => void>();
  const prepare = vi.fn<(sql: string) => { run: typeof run }>(() => ({ run }));
  const connection = {
    close: vi.fn<() => void>(),
    exec: vi.fn<(statement: string) => void>(),
    prepare,
  };
  return {
    connection,
    openSqlite: vi.fn<() => Promise<typeof connection>>(() => Promise.resolve(connection)),
    prepare,
    run,
  };
});

vi.mock("./sqlite.js", () => ({ openSqlite: sqlite.openSqlite }));

type TelemetryStore = {
  readonly MAX_PROVIDER_REQUESTS: number;
  readonly MAX_RUNS: number;
  readonly MAX_TOOL_CALLS: number;
  readonly MAX_TURNS: number;
  readonly pruneAll: () => Promise<void>;
  readonly resetTelemetryDb: () => void;
};

const store = (await import(new URL("./store.js", import.meta.url).href)) as TelemetryStore;
const { MAX_PROVIDER_REQUESTS, MAX_RUNS, MAX_TOOL_CALLS, MAX_TURNS, pruneAll, resetTelemetryDb } =
  store;

describe("telemetry store pruning", () => {
  beforeEach(() => {
    resetTelemetryDb();
    sqlite.openSqlite.mockClear();
    sqlite.prepare.mockClear();
    sqlite.run.mockClear();
  });

  it("uses static table statements with bound retention caps", async () => {
    await pruneAll();

    expect(sqlite.prepare.mock.calls).toEqual([
      ["delete from runs where id <= (select coalesce(max(id), 0) from runs) - ?"],
      ["delete from turns where id <= (select coalesce(max(id), 0) from turns) - ?"],
      ["delete from tool_calls where id <= (select coalesce(max(id), 0) from tool_calls) - ?"],
      [
        "delete from provider_requests where id <= (select coalesce(max(id), 0) from provider_requests) - ?",
      ],
    ]);
    expect(sqlite.run.mock.calls).toEqual([
      [MAX_RUNS],
      [MAX_TURNS],
      [MAX_TOOL_CALLS],
      [MAX_PROVIDER_REQUESTS],
    ]);
  });
});
