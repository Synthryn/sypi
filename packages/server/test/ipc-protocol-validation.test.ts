import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleIpcRequest } from "../src/handler.ts";
import {
  parseRequestLine,
  parseResponseLine,
  parseRpcStreamLine,
  type RpcClientMessage,
  type ServerRequest,
  type ServerResponse,
} from "../src/ipc/protocol.ts";

// The dispatch targets are not under test; stubbing them keeps this suite off
// the supervisor's child-process and credential graph.
vi.mock("../src/supervisor.ts", () => ({ supervisor: {} }));

const previousServerDir = process.env.SYPI_SERVER_DIR;
let tempDir: string;

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "sypi-ipc-protocol-test-"));
  process.env.SYPI_SERVER_DIR = join(tempDir, "server");
});

afterAll(() => {
  if (previousServerDir === undefined) delete process.env.SYPI_SERVER_DIR;
  else process.env.SYPI_SERVER_DIR = previousServerDir;
  rmSync(tempDir, { recursive: true, force: true });
});

function requestError(line: string): string {
  const parsed = parseRequestLine(line);
  if (parsed.ok) throw new Error(`expected rejection, got ${JSON.stringify(parsed.request)}`);
  return parsed.error;
}

function acceptedRequest(request: unknown): ServerRequest {
  const parsed = parseRequestLine(JSON.stringify(request));
  if (!parsed.ok) throw new Error(`expected acceptance, got ${parsed.error}`);
  return parsed.request;
}

function responseError(line: string): string {
  const parsed = parseResponseLine(line);
  if (parsed.ok) throw new Error(`expected rejection, got ${JSON.stringify(parsed.response)}`);
  return parsed.error;
}

function acceptedResponse(response: unknown): ServerResponse {
  const parsed = parseResponseLine(JSON.stringify(response));
  if (!parsed.ok) throw new Error(`expected acceptance, got ${parsed.error}`);
  return parsed.response;
}

function streamFrameError(line: string): string {
  const parsed = parseRpcStreamLine(line);
  if (parsed.ok) throw new Error(`expected rejection, got ${JSON.stringify(parsed.message)}`);
  return parsed.error;
}

function acceptedStreamFrame(frame: unknown): RpcClientMessage {
  const parsed = parseRpcStreamLine(JSON.stringify(frame));
  if (!parsed.ok) throw new Error(`expected acceptance, got ${parsed.error}`);
  return parsed.message;
}

const instanceSummary = { id: "i1", status: "online", cwd: "/tmp/work" };

describe("parseRequestLine", () => {
  it("reports unparsable JSON instead of throwing", () => {
    expect(requestError("{not json")).toContain("ipc: request is not valid JSON");
  });

  it("rejects lines that are not JSON objects", () => {
    expect(requestError("42")).toBe('ipc: request must be a JSON object with a "type"');
    expect(requestError("null")).toBe('ipc: request must be a JSON object with a "type"');
    expect(requestError('[{"type":"list"}]')).toBe(
      'ipc: request must be a JSON object with a "type"',
    );
  });

  it("rejects a missing or wrong-typed request type", () => {
    expect(requestError('{"cwd":"/tmp"}')).toBe('ipc: request "type" must be a string');
    expect(requestError('{"type":9}')).toBe('ipc: request "type" must be a string');
  });

  it("names the valid requests when the type is unknown", () => {
    const error = requestError('{"type":"bogus"}');

    expect(error).toContain('ipc: unknown request type "bogus"');
    expect(error).toContain("spawn");
    expect(error).toContain("rpc_stream");
  });

  it("bounds the unknown type it echoes back", () => {
    const error = requestError(JSON.stringify({ type: "x".repeat(5000) }));

    expect(error).toContain(`"${"x".repeat(60)}..."`);
    expect(error.length).toBeLessThan(300);
  });

  it("rejects wrong-typed fields", () => {
    expect(requestError('{"type":"spawn","cwd":123}')).toBe(
      'ipc: invalid "spawn" request: cwd must be string',
    );
    expect(requestError('{"type":"stop","instanceId":null}')).toBe(
      'ipc: invalid "stop" request: instanceId must be string',
    );
    expect(requestError('{"type":"spawn","cwd":"/tmp","label":7}')).toBe(
      'ipc: invalid "spawn" request: label must be string',
    );
  });

  it("rejects missing required fields", () => {
    expect(requestError('{"type":"spawn"}')).toContain("cwd");
    expect(requestError('{"type":"status"}')).toContain("instanceId");
  });

  it("rejects an rpc request whose command is malformed", () => {
    expect(requestError('{"type":"rpc","instanceId":"i1","command":{"type":"prompt"}}')).toContain(
      'ipc: invalid "rpc" request: invalid "prompt" command',
    );
    expect(
      requestError('{"type":"rpc","instanceId":"i1","command":{"type":"bash","command":42}}'),
    ).toBe('ipc: invalid "rpc" request: invalid "bash" command: command must be string');
    expect(requestError('{"type":"rpc","instanceId":"i1","command":42}')).toContain(
      "command must be a JSON object",
    );
    expect(requestError('{"type":"rpc","instanceId":"i1"}')).toBe(
      'ipc: invalid "rpc" request: must have required properties command',
    );
  });

  it("accepts valid requests unchanged", () => {
    const requests = [
      { type: "list" },
      { type: "spawn", cwd: "/tmp/work" },
      { type: "spawn", cwd: "/tmp/work", label: "one" },
      { type: "stop", instanceId: "i1" },
      { type: "status", instanceId: "i1" },
      { type: "rpc_stream", instanceId: "i1" },
      { type: "rpc", instanceId: "i1", command: { type: "get_state", id: "c1" } },
    ];

    for (const request of requests) {
      expect(acceptedRequest(request)).toEqual(request);
    }
  });
});

describe("parseResponseLine", () => {
  it("reports the literal an unhandled request used to leave on the socket", () => {
    expect(responseError("undefined")).toContain("ipc: response is not valid JSON");
  });

  it("rejects unknown and wrong-typed responses", () => {
    expect(responseError('{"type":"bogus_result","ok":true}')).toContain(
      'ipc: unknown response type "bogus_result"',
    );
    expect(responseError('{"type":"spawn_result","ok":"yes"}')).toBe(
      'ipc: invalid "spawn_result" response: ok must be boolean',
    );
    expect(
      responseError(
        JSON.stringify({
          type: "list_result",
          ok: true,
          instances: [{ ...instanceSummary, status: "melting" }],
        }),
      ),
    ).toContain("instances.0.status");
  });

  it("accepts valid responses unchanged", () => {
    const responses = [
      { type: "spawn_result", ok: true, instance: instanceSummary },
      { type: "list_result", ok: true, instances: [instanceSummary] },
      { type: "stop_result", ok: true, instanceId: "i1" },
      { type: "status_result", ok: false, error: "gone" },
      { type: "rpc_ready", ok: true, instance: instanceSummary },
      { type: "error", ok: false, error: "boom" },
      {
        type: "rpc_result",
        ok: true,
        response: { id: "c1", type: "response", command: "get_state", success: true, data: {} },
      },
    ];

    for (const response of responses) {
      expect(acceptedResponse(response)).toEqual(response);
    }
  });
});

describe("parseRpcStreamLine", () => {
  it("rejects malformed stream frames", () => {
    for (const line of ["{not json", '{"type":"prompt","message":123}', '{"type":"bogus"}']) {
      expect(streamFrameError(line).startsWith("ipc: ")).toBe(true);
    }
  });

  it("accepts commands and extension UI responses", () => {
    for (const frame of [
      { type: "abort", id: "c1" },
      { type: "extension_ui_response", id: "u1", cancelled: true },
    ]) {
      expect(acceptedStreamFrame(frame)).toEqual(frame);
    }
  });
});

describe("handleIpcRequest", () => {
  it("answers a request type the switch does not cover", async () => {
    const response = await handleIpcRequest({ type: "bogus" } as unknown as ServerRequest);

    expect(response).toEqual({ type: "error", ok: false, error: "ipc: unhandled request" });
  });
});
