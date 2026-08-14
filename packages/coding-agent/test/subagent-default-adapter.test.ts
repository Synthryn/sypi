import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultSubagentToolAdapter } from "../src/core/subagent-default-adapter.ts";
import type { ExtensionContext } from "../src/core/extensions/types.ts";
import type { SubagentAgentDef } from "../src/core/subagent-facade.ts";
import type { noteSubagentExhaustion } from "../src/core/subagent-host-policy.ts";
import type * as SubagentChildModule from "../src/core/subagent-child.ts";
import type * as SubagentHostPolicyModule from "../src/core/subagent-host-policy.ts";

const mocks = vi.hoisted(() => ({
  noteSubagentExhaustion: vi.fn<typeof noteSubagentExhaustion>(),
}));

vi.mock("../src/core/subagent-child.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof SubagentChildModule>();
  return {
    ...actual,
    // The real launcher spawns a child process; stand in with a handle whose
    // `wait` rejects, matching a child that dies before it can settle.
    launchChild: () => ({
      wait: Promise.reject(new Error("429 rate limit exceeded")),
      cancel: () => {},
    }),
  };
});

vi.mock("../src/core/subagent-host-policy.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof SubagentHostPolicyModule>();
  const def: SubagentAgentDef = {
    name: "tester",
    description: "test agent",
    model: "acme/model-1",
    prompt: "do the task",
  };
  mocks.noteSubagentExhaustion.mockImplementation(actual.noteSubagentExhaustion);
  return {
    ...actual,
    loadAllSubagentDefinitions: () => new Map([["tester", def]]),
    // Skip the real provider/auth/cooldown routing chain — this suite only
    // exercises what happens once a child handle exists and its wait rejects.
    resolveSubagentDefinition: (definition: SubagentAgentDef) => definition,
    noteSubagentExhaustion: mocks.noteSubagentExhaustion,
  };
});

function ctxFor(cwd: string): ExtensionContext {
  return {
    cwd,
    isProjectTrusted: () => false,
    readScopedSettings: () => undefined,
  } as unknown as ExtensionContext;
}

describe("default subagent adapter — child wait rejection", () => {
  afterEach(() => {
    mocks.noteSubagentExhaustion.mockClear();
  });

  it("still notes exhaustion when the child handle's wait rejects, instead of dropping it", async () => {
    const adapter = createDefaultSubagentToolAdapter();
    const ctx = ctxFor(process.cwd());

    const result = await adapter.execute(
      { op: "spawn", name: "tester", task: "do work" },
      ctx,
      undefined,
    );
    expect(result.isError).not.toBe(true);

    // The rejection is handled asynchronously after spawn() returns; poll for it
    // instead of guessing how many microtask turns it takes to settle.
    await vi.waitFor(() => {
      expect(mocks.noteSubagentExhaustion).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ name: "tester" }),
        { ok: false, result: "429 rate limit exceeded" },
      );
    });
  });
});
