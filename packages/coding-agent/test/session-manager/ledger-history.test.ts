import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSessionLedgerHistory } from "../../src/core/session-manager.ts";

describe("readSessionLedgerHistory", () => {
  it("reads only bounded ledger entries and excludes the active session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sypi-ledger-history-"));
    const active = join(dir, "2026-08-02_active.jsonl");
    await writeFile(
      join(dir, "2026-08-01_previous.jsonl"),
      [
        '{"type":"session","version":4,"id":"previous","timestamp":"2026-08-01T00:00:00.000Z","cwd":"/tmp"}',
        '{"type":"message","id":"message","parentId":null,"timestamp":"2026-08-01T00:00:01.000Z","message":{"role":"user","content":"private"}}',
        '{"type":"token_usage","id":"usage","parentId":"message","timestamp":"2026-08-01T00:00:02.000Z","provider":"openai","modelId":"gpt","input":10,"output":2,"cacheRead":3,"cacheWrite":4}',
        '{"type":"retry","id":"retry","parentId":"usage","timestamp":"2026-08-01T00:00:03.000Z","provider":"openai","modelId":"gpt","attempt":1,"outcome":"succeeded"}',
      ].join("\n"),
    );
    await writeFile(
      active,
      '{"type":"token_usage","id":"active","parentId":null,"timestamp":"2026-08-02T00:00:00.000Z","provider":"openai","modelId":"gpt","input":99,"output":0,"cacheRead":0,"cacheWrite":0}\n',
    );

    const entries = await readSessionLedgerHistory(dir, {
      excludeSessionFile: active,
      maxSessions: 2,
    });

    expect(entries).toEqual([
      {
        type: "token_usage",
        id: "usage",
        parentId: "message",
        timestamp: "2026-08-01T00:00:02.000Z",
        provider: "openai",
        modelId: "gpt",
        input: 10,
        output: 2,
        cacheRead: 3,
        cacheWrite: 4,
      },
      {
        type: "retry",
        id: "retry",
        parentId: "usage",
        timestamp: "2026-08-01T00:00:03.000Z",
        provider: "openai",
        modelId: "gpt",
        attempt: 1,
        outcome: "succeeded",
      },
    ]);
  });
});
