import { describe, expect, it } from "vitest";
import type { AgentSessionRuntime } from "../src/core/agent-session-runtime.ts";
import { createExtensionUIContext } from "../src/modes/rpc/rpc-extension-ui-context.ts";
import type { RpcExtensionUIRequest } from "../src/modes/rpc/rpc-types.ts";

/** The RPC request union must accept the working-message variant (type-level). */
function acceptRequest(request: RpcExtensionUIRequest): RpcExtensionUIRequest {
  return request;
}

function context(output: (frame: RpcExtensionUIRequest) => void) {
  const fakeRuntimeHost = {
    services: {
      cwd: "/tmp",
      agentDir: "/tmp/agent",
      modelRuntime: {},
      settingsManager: { isProjectTrusted: () => false },
    },
  } as unknown as AgentSessionRuntime;
  return createExtensionUIContext(fakeRuntimeHost, new Map(), (frame) => {
    output(frame as RpcExtensionUIRequest);
  });
}

describe("RPC extension UI working message", () => {
  it("emits a setWorkingMessage frame with the message", () => {
    const frames: RpcExtensionUIRequest[] = [];
    const ui = context((frame) => frames.push(frame));

    ui.setWorkingMessage("running npm install");

    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      type: "extension_ui_request",
      method: "setWorkingMessage",
      message: "running npm install",
    });
  });

  it("omits the message when clearing the working indicator", () => {
    const frames: RpcExtensionUIRequest[] = [];
    const ui = context((frame) => frames.push(frame));

    ui.setWorkingMessage();

    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ type: "extension_ui_request", method: "setWorkingMessage" });
    expect(frames[0]).not.toHaveProperty("message");
  });

  it("keeps the setWorkingMessage request valid in the protocol union", () => {
    const frame = acceptRequest({
      type: "extension_ui_request",
      id: "id",
      method: "setWorkingMessage",
      message: "building",
    });
    expect(frame.method).toBe("setWorkingMessage");
  });
});
