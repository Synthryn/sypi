import { describe, expect, it } from "vitest";
import {
  parseRpcCommand,
  parseRpcFrame,
  type RpcClientFrame,
  type RpcCommand,
  type RpcFrameRejection,
} from "../src/modes/rpc/rpc-types.ts";

function rejection(value: unknown): RpcFrameRejection {
  const parsed = parseRpcCommand(value);
  if (parsed.ok) throw new Error(`expected rejection, got ${JSON.stringify(parsed.command)}`);
  return parsed;
}

function accepted(value: unknown): RpcCommand {
  const parsed = parseRpcCommand(value);
  if (!parsed.ok) throw new Error(`expected acceptance, got ${parsed.error}`);
  return parsed.command;
}

function frameRejection(value: unknown): RpcFrameRejection {
  const parsed = parseRpcFrame(value);
  if (parsed.ok) throw new Error(`expected rejection, got ${JSON.stringify(parsed.frame)}`);
  return parsed;
}

function acceptedFrame(value: unknown): RpcClientFrame {
  const parsed = parseRpcFrame(value);
  if (!parsed.ok) throw new Error(`expected acceptance, got ${parsed.error}`);
  return parsed.frame;
}

describe("parseRpcCommand", () => {
  it("rejects frames that are not JSON objects", () => {
    for (const value of [42, "prompt", null, [{ type: "prompt", message: "hi" }], true]) {
      expect(rejection(value).error).toBe('command must be a JSON object with a "type"');
    }
  });

  it("rejects a missing or wrong-typed command type", () => {
    expect(rejection({ message: "hi" }).error).toBe('command "type" must be a string');
    expect(rejection({ type: 7 }).error).toBe('command "type" must be a string');
  });

  it("names the valid commands when the type is unknown", () => {
    const rejected = rejection({ type: "bogus", message: "hi" });

    expect(rejected.command).toBe("bogus");
    expect(rejected.error).toContain('unknown command type "bogus"');
    expect(rejected.error).toContain("prompt");
    expect(rejected.error).toContain("get_commands");
  });

  it("bounds the unknown type it echoes back", () => {
    const rejected = rejection({ type: "x".repeat(5000) });

    expect(rejected.command).toBe(`${"x".repeat(60)}...`);
    expect(rejected.error.length).toBeLessThan(600);
  });

  it("rejects wrong-typed scalar payloads", () => {
    expect(rejection({ type: "prompt", message: 123 }).error).toBe(
      'invalid "prompt" command: message must be string',
    );
    expect(rejection({ type: "bash", command: 42 }).error).toBe(
      'invalid "bash" command: command must be string',
    );
    expect(rejection({ type: "set_auto_compaction", enabled: "yes" }).error).toBe(
      'invalid "set_auto_compaction" command: enabled must be boolean',
    );
  });

  it("rejects missing required payloads", () => {
    expect(rejection({ type: "prompt" }).error).toContain("message");
    expect(rejection({ type: "fork" }).error).toContain("entryId");
  });

  it("rejects values outside a closed set", () => {
    expect(rejection({ type: "set_thinking_level", level: "turbo" }).error).toContain("level");
    expect(rejection({ type: "set_steering_mode", mode: "sometimes" }).error).toContain("mode");
  });

  it("reports the path of a nested failure", () => {
    expect(
      rejection({ type: "prompt", message: "hi", images: [{ type: "image", data: "AA==" }] }).error,
    ).toContain("images.0");
  });

  it("keeps a usable id on the rejection so the client can correlate it", () => {
    expect(rejection({ id: "c1", type: "prompt", message: 1 }).id).toBe("c1");
    expect(rejection({ id: 5, type: "prompt", message: 1 }).id).toBeUndefined();
  });

  it("accepts valid commands unchanged", () => {
    const commands = [
      { id: "c1", type: "get_state" },
      { type: "prompt", message: "hi", streamingBehavior: "steer" },
      {
        type: "prompt",
        message: "hi",
        images: [{ type: "image", data: "AA==", mimeType: "image/png" }],
      },
      { type: "bash", command: "ls", excludeFromContext: true },
      { type: "set_thinking_level", level: "high" },
      { type: "set_model", provider: "anthropic", modelId: "claude-sonnet-4-5" },
    ];

    for (const command of commands) {
      expect(accepted(command)).toEqual(command);
    }
  });

  it("tolerates properties a newer client adds", () => {
    expect(accepted({ type: "get_state", futureField: { nested: true } })).toMatchObject({
      type: "get_state",
    });
  });
});

describe("parseRpcFrame", () => {
  it("accepts each extension UI response shape", () => {
    for (const response of [
      { type: "extension_ui_response", id: "u1", value: "text" },
      { type: "extension_ui_response", id: "u1", confirmed: false },
      { type: "extension_ui_response", id: "u1", cancelled: true },
    ]) {
      expect(acceptedFrame(response)).toEqual(response);
    }
  });

  it("rejects an extension UI response with no answer or a wrong-typed id", () => {
    for (const response of [
      { type: "extension_ui_response", id: "u1" },
      { type: "extension_ui_response", id: 5, value: "text" },
      { type: "extension_ui_response", id: "u1", confirmed: "yes" },
    ]) {
      const rejected = frameRejection(response);

      expect(rejected.command).toBe("extension_ui_response");
      expect(rejected.error).toContain("invalid extension_ui_response");
    }
  });

  it("routes anything else through command validation", () => {
    expect(acceptedFrame({ type: "abort", id: "a1" })).toEqual({ type: "abort", id: "a1" });
    expect(frameRejection({ type: "steer", message: null }).error).toContain("message");
  });
});
