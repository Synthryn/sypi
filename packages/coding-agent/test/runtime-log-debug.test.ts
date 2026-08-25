import { describe, expect, test } from "vitest";
import { RuntimeLog } from "../src/core/runtime-log.ts";
import { runtimeLogRows } from "../src/modes/interactive/components/settings-debug-runtime-diagnostics.ts";
import type { DebugRuntimeHost } from "../src/modes/interactive/components/settings-debug-runtime-shared.ts";

function hostWithLog(runtimeLog: RuntimeLog): DebugRuntimeHost {
  return { runtimeHost: { runtimeLog } } as unknown as DebugRuntimeHost;
}

function runtimeLogSection(runtimeLog: RuntimeLog) {
  const section = runtimeLogRows(hostWithLog(runtimeLog))[0];
  if (section === undefined) throw new Error("runtime log section is missing");
  return section;
}

describe("runtime log debug rows", () => {
  test("has a useful empty state", () => {
    expect(runtimeLogSection(new RuntimeLog())).toEqual({
      title: "runtime log",
      rows: [
        {
          label: "status",
          value: "empty",
          detail: "no recoverable runtime notices were recorded in this session",
        },
      ],
    });
  });

  test("shows newest entries first with full detail", () => {
    let now = 0;
    const runtimeLog = new RuntimeLog({ now: () => now });
    runtimeLog.record({ level: "info", source: "interactive", message: "ready" });
    now = 1000;
    runtimeLog.record({
      level: "error",
      source: "extension:tool_call",
      message: "extension: failed",
      detail: "Error: failed\n    at hook.ts:1:1",
    });

    expect(runtimeLogSection(runtimeLog).rows).toEqual([
      {
        label: "2 · error · extension:tool_call",
        value: "extension: failed",
        detail: "1970-01-01T00:00:01.000Z\nError: failed\n    at hook.ts:1:1",
      },
      {
        label: "1 · info · interactive",
        value: "ready",
        detail: "1970-01-01T00:00:00.000Z",
      },
    ]);
  });
});
