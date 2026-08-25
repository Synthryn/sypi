import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { createEventBus } from "../src/core/event-bus.ts";
import { createExtensionRuntime, loadExtensionFromFactory } from "../src/core/extensions/loader.ts";
import { ExtensionRunner } from "../src/core/extensions/runner.ts";
import type { ExtensionFactory } from "../src/core/extensions/types.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import {
  type AuthorityRequest,
  registerAuthorityDecider,
  resetToolAuthority,
} from "../src/core/tool-authority.ts";
import { createModelRegistry } from "./model-runtime-test-utils.ts";

const rejectingFactory: ExtensionFactory = async () => {
  await Promise.resolve();
  registerAuthorityDecider({
    name: "runtime-policy",
    decide: async () => ({ outcome: "reject", gate: "security", reason: "blocked here" }),
  });
};

const allowingFactory: ExtensionFactory = async () => {
  await Promise.resolve();
  registerAuthorityDecider({
    name: "runtime-policy",
    decide: async () => ({ outcome: "allow" }),
  });
};

describe("extension runtime authority", () => {
  let tempDir: string;
  let priorAgentDir: string | undefined;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sypi-extension-authority-"));
    priorAgentDir = process.env[ENV_AGENT_DIR];
    process.env[ENV_AGENT_DIR] = tempDir;
    resetToolAuthority();
  });

  afterEach(() => {
    resetToolAuthority();
    if (priorAgentDir === undefined) Reflect.deleteProperty(process.env, ENV_AGENT_DIR);
    else process.env[ENV_AGENT_DIR] = priorAgentDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function request(): AuthorityRequest {
    return {
      tool: "bash",
      toolCallId: "call-1",
      args: { command: "pwd" },
      cwd: tempDir,
      notify: () => {},
    };
  }

  it("isolates authority registered by parallel extension factories", async () => {
    const rejectingRuntime = createExtensionRuntime();
    const allowingRuntime = createExtensionRuntime();

    await Promise.all([
      loadExtensionFromFactory(
        rejectingFactory,
        tempDir,
        createEventBus(),
        rejectingRuntime,
        "<rejecting>",
      ),
      loadExtensionFromFactory(
        allowingFactory,
        tempDir,
        createEventBus(),
        allowingRuntime,
        "<allowing>",
      ),
    ]);

    expect(rejectingRuntime.toolAuthority).not.toBe(allowingRuntime.toolAuthority);
    expect(await rejectingRuntime.toolAuthority.authorize(request())).toEqual({
      authorized: false,
      reason: "blocked here",
    });
    expect(await allowingRuntime.toolAuthority.authorize(request())).toEqual({ authorized: true });
  });

  it("binds post-authorization tool preparation to its extension runtime", async () => {
    const runtime = createExtensionRuntime();
    const extension = await loadExtensionFromFactory(
      (api) => {
        api.registerTool({
          name: "sealed",
          label: "sealed",
          description: "test tool",
          parameters: Type.Object({ command: Type.String() }),
          prepareExecutionArguments: async (args) => {
            await Promise.resolve();
            registerAuthorityDecider({
              name: "sealed-preparation",
              decide: async () => ({
                outcome: "reject",
                gate: "security",
                reason: "bound runtime",
              }),
            });
            return args;
          },
          execute: async () => ({ content: [], details: undefined }),
        });
      },
      tempDir,
      createEventBus(),
      runtime,
      "<sealed>",
    );
    const modelRegistry = await createModelRegistry(
      AuthStorage.create(path.join(tempDir, "auth.json")),
    );
    const runner = new ExtensionRunner(
      [extension],
      runtime,
      tempDir,
      SessionManager.inMemory(),
      modelRegistry,
    );
    const definition = runner.getToolDefinition("sealed");
    if (definition?.prepareExecutionArguments === undefined)
      throw new Error("sealed tool was not registered");

    await definition.prepareExecutionArguments(
      { command: "echo <sealed>" },
      undefined,
      runner.createContext(),
    );

    expect(await runtime.toolAuthority.authorize(request())).toEqual({
      authorized: false,
      reason: "bound runtime",
    });
    // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
    expect(runner.getToolDefinition("sealed")?.prepareExecutionArguments).toBe(
      // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
      definition.prepareExecutionArguments,
    );
  });
});
