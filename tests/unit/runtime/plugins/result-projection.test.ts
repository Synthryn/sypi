import { expect, it } from "vitest";
import type { ClientSubmitResult } from "../../../../packages/runtime/src/sessions/client-submit.ts";
import type { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import {
  bindResultProjection,
  noteCommandLine,
  projectToolResult,
} from "../../../../packages/runtime/src/plugins/result-projection.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { isPluginHostJson } from "../../../../packages/protocol/src/plugin-host-guards.ts";
import { type PluginHostJson } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { isResultProjectionInput } from "../../../../packages/protocol/src/result-projection-contract.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
function fixture(
  output: unknown = { supported: true, text: "ERROR: critical", transform: "test-v1" },
  settings: PluginHostJson = null,
) {
  let calls = 0;
  const lines: (string | undefined)[] = [];
  const admitted = {
    execution: { runId: "run", profileId: "profile", configRevision: "config" },
    admission: {
      scope: {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "profile" },
        clientId: "client",
        submissionId: "submission",
      },
      profile: {
        profile: {
          profileId: "profile",
          sections: {
            pluginConfiguration: {
              values: {
                hostSettings: [
                  { origin: "local:sypi-reducer", packageId: "reducer", value: settings },
                ],
              },
            },
          },
        },
      },
    },
    customization: {
      bindings: [
        {
          registrationId: "registration",
          revision: "revision",
          package: { id: "reducer" },
          key: {
            origin: "local:sypi-reducer",
            packageId: "reducer",
            contributionId: "reduce",
            generation: "generation",
          },
        },
      ],
    },
  } as unknown as Admitted;
  const dispatcher = {
    customizationDescriptor: () => ({ kind: "transforming-hook", phase: "tool.after_result" }),
    invokeCustomization: async (_reference: unknown, input: unknown) => {
      expect(isPluginHostJson(input)).toBe(true);
      expect(isResultProjectionInput(input)).toBe(true);
      if (!isResultProjectionInput(input)) throw new Error("invalid projection input");
      expect(JSON.parse(input.result.join(""))).toHaveProperty("operation");
      calls++;
      lines.push(input.commandLine);
      if (output instanceof Error) throw output;
      return { status: "completed", output };
    },
  } as unknown as PluginCommandDispatcher;
  return { admitted, dispatcher, calls: () => calls, lines };
}
it("leaves absent and unavailable-original projections untouched without invoking a plugin", async () => {
  const f = fixture();
  const result = { status: "completed", operation: "read", text: "é".repeat(9000) };
  expect(await projectToolResult(f.admitted, "effect", result)).toBe(result);
  bindResultProjection(f.admitted, f.dispatcher, async () => false);
  expect(await projectToolResult(f.admitted, "effect", result)).toBe(result);
  expect(f.calls()).toBe(0);
});
it("preserves every producer failure status and nonzero exit even when a projector claims success", async () => {
  const f = fixture({
    supported: true,
    text: "success",
    transform: "test-v1",
    status: "completed",
  });
  bindResultProjection(f.admitted, f.dispatcher, async () => true);
  for (const status of ["failed", "cancelled", "stale", "refused", "unknown", "completed"]) {
    const result = {
      status,
      operation: "command",
      exitCode: 7,
      signal: null,
      stderr: "ERROR: late\n",
      stdout: "ordinary".repeat(2000),
    };
    const before = JSON.stringify(result);
    const projected = await projectToolResult(f.admitted, "effect", result);
    expect(projected["status"]).toBe(status);
    expect(projected["exitCode"]).toBe(7);
    const projection = projected["projection"] as ControlObject;
    expect(projection["omittedErrors"]).toBe(true);
    expect(projection["reference"]).toEqual({ submissionId: "submission", effectId: "effect" });
    expect(JSON.stringify(result)).toBe(before);
  }
});
it("bounds fallback on malformed, failed and unsupported reducers without inventing a successful result", async () => {
  for (const output of [
    new Error("plugin died"),
    { supported: true, text: "x".repeat(5000), transform: "bad" },
    { supported: false, text: "", transform: "unsupported" },
  ]) {
    const f = fixture(output);
    bindResultProjection(f.admitted, f.dispatcher, async () => true);
    const projected = await projectToolResult(f.admitted, "effect", {
      status: "failed",
      operation: "command",
      reason: "runner-rejected",
      stderr: "é".repeat(8000),
    });
    expect(projected["status"]).toBe("failed");
    expect(projected["reason"]).toBe("runner-rejected");
    const projection = projected["projection"] as ControlObject;
    expect(projection["fallback"]).toBe(true);
    expect(projection["omittedErrors"]).toBe(true);
    expect(typeof projection["text"]).toBe("string");
    expect(Buffer.byteLength(projection["text"] as string)).toBeLessThanOrEqual(4096);
    expect(projection["text"]).not.toContain("�");
  }
});

it("freezes per-tool bypass and UTF-8 budgets without mutating canonical results", async () => {
  const settings = { resultProjection: { read: { enabled: false }, command: { maxBytes: 64 } } };
  const f = fixture({ supported: true, text: "é".repeat(80), transform: "too-large" }, settings);
  bindResultProjection(f.admitted, f.dispatcher, async () => true);
  settings.resultProjection.read.enabled = true;
  settings.resultProjection.command.maxBytes = 4096;
  const read = { status: "completed", operation: "read", text: "read".repeat(2000) };
  expect(await projectToolResult(f.admitted, "read", read)).toBe(read);
  expect(f.calls()).toBe(0);
  const command = { status: "failed", operation: "command", exitCode: 9, stderr: "é".repeat(4000) };
  const result = await projectToolResult(f.admitted, "command", command);
  expect(result["status"]).toBe("failed");
  expect(result["exitCode"]).toBe(9);
  const projection = result["projection"] as ControlObject;
  expect(projection["fallback"]).toBe(true);
  expect(Buffer.byteLength(projection["text"] as string)).toBeLessThanOrEqual(64);
  expect(command.stderr).toBe("é".repeat(4000));
  expect(f.calls()).toBe(1);
});
it("does not start another projection after its active turn has been cancelled", async () => {
  const f = fixture();
  bindResultProjection(f.admitted, f.dispatcher, async () => true);
  const result = { status: "completed", operation: "read", text: "x".repeat(9000) };
  expect((await projectToolResult(f.admitted, "permitted", result))["projection"]).toMatchObject({
    fallback: false,
  });
  const controller = new AbortController();
  controller.abort();
  expect(await projectToolResult(f.admitted, "cancelled", result, controller.signal)).toBe(result);
  expect(f.calls()).toBe(1);
});

it("projection input refuses JSON containers masquerading as producer identifiers", () => {
  const input = {
    phase: "tool.after_result",
    producer: "read",
    result: ["{}"],
    reference: { submissionId: "submission", effectId: "effect" },
    maxBytes: 256,
  };
  expect(isResultProjectionInput(input)).toBe(true);
  expect(isResultProjectionInput({ ...input, producer: ["read"] })).toBe(false);
  expect(isResultProjectionInput({ ...input, producer: { operation: "read" } })).toBe(false);
});

it("tells the projector the command line a command ran, as a shell reads it", async () => {
  const f = fixture();
  bindResultProjection(f.admitted, f.dispatcher, async () => true);
  const result = {
    status: "completed",
    operation: "command",
    exitCode: 0,
    stdout: "ordinary".repeat(2000),
    stderr: "",
  };
  noteCommandLine(f.admitted, "direct", "/usr/bin/git", ["status"]);
  noteCommandLine(f.admitted, "shell", "/bin/bash", ["-lc", "  /usr/bin/make -j4 && true"]);
  for (const id of ["direct", "shell", "unnoted"]) await projectToolResult(f.admitted, id, result);
  await projectToolResult(f.admitted, "direct", {
    status: "completed",
    operation: "read",
    text: "é".repeat(9000),
  });
  expect(f.lines).toEqual(["git status", "  /usr/bin/make -j4 && true", undefined, undefined]);
});
