import { describe, expect, it } from "vitest";
import { CodeMode, toOutput } from "../src/codemode.ts";
import { Host, type Request } from "../src/host.ts";
import { failure } from "../src/outcome.ts";
import { RULES } from "../src/instructions.ts";
import type { PluginHostInstance } from "@synthryn/sypi/sdk/host";
import {
  matchesToolSchema,
  type ToolSchema,
} from "../../../packages/protocol/src/plugin-customization-contract.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { run } from "./helpers.ts";

/** A host that answers like the real one: a catalog, nested calls by name, and a ledger of what it saw. */
function fake(
  tools: Record<string, (args: unknown) => { status: string; text: string } | "refuse">,
  selected = true,
) {
  const seen: {
    method: string;
    effect?: { kind: string; name?: string; argumentsJson?: string };
  }[] = [];
  const actions = new Map<string, { kind: string; name?: string; argumentsJson?: string }>();
  const request = (async (method: string, params: Record<string, unknown>) => {
    const effect = params["effect"] as
      | { kind: string; name?: string; argumentsJson?: string }
      | undefined;
    seen.push(effect ? { method, effect } : { method });
    switch (method) {
      case "host.configuration.read":
        return { configuration: { maxToolCalls: 5 } };
      case "host.effect.admit":
        if (effect) actions.set("a", effect);
        return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
      case "host.effect.cancel":
        return { status: "accepted" };
      case "host.effect.execute": {
        const action = actions.get(params["actionId"] as string);
        if (!action) throw new Error("unknown action");
        if (action.kind === "tool.catalog")
          return {
            status: "completed",
            value: {
              selected,
              omitted: 0,
              tools: Object.keys(tools).map((name) => ({
                name,
                description: `Tool ${name}.`,
                schema: '{"type":"object","properties":{"value":{"type":"number"}}}',
              })),
            },
          };
        const answer = tools[action.name ?? ""]?.(JSON.parse(action.argumentsJson ?? "null"));
        if (!answer) throw new Error("unknown tool");
        return answer === "refuse"
          ? { status: "refused", reason: "not-authorized", value: null }
          : { status: "completed", value: answer };
      }
    }
    throw new Error(method);
  }) as unknown as Request;
  const host = new Host({ instanceId: "i" } as PluginHostInstance, request);
  return { codemode: new CodeMode(host), seen };
}
const parsed = (output: unknown) =>
  output as {
    ok: boolean;
    result: string;
    diagnostics: { kind: string; message: string }[];
    calls: { tool: string; status: string }[];
  };

describe("the tool", () => {
  it("runs a program against the run's catalog, each nested call by name with its arguments as JSON text", async () => {
    const { codemode, seen } = fake({
      add: (args) => ({
        status: "completed",
        text: JSON.stringify({ sum: (args as { value: number }).value + 1 }),
      }),
    });
    const out = parsed(
      await codemode.run(
        "o",
        { code: "const r = await tools.add({ value: 2 }); return r.sum" },
        new AbortController().signal,
      ),
    );
    expect(out).toMatchObject({
      ok: true,
      result: "3",
      calls: [{ tool: "add", status: "completed" }],
    });
    expect(seen.filter((s) => s.effect?.kind === "tool.nested").map((s) => s.effect)).toEqual([
      { kind: "tool.nested", name: "add", argumentsJson: '{"value":2}' },
    ]);
  });

  it("makes a refused or denied nested call a catchable error and an uncaught one a diagnostic", async () => {
    const { codemode } = fake({
      edit: () => "refuse",
      write: () => ({ status: "denied", text: "Not allowed (policy)" }),
    });
    const caught = parsed(
      await codemode.run(
        "o",
        { code: "try { await tools.edit({}) } catch (e) { return [e.status, e.tool] }" },
        new AbortController().signal,
      ),
    );
    expect(JSON.parse(caught.result)).toEqual(["denied", "edit"]);
    const uncaught = parsed(
      await codemode.run("o", { code: "await tools.write({})" }, new AbortController().signal),
    );
    expect(uncaught).toMatchObject({
      ok: false,
      calls: [{ tool: "write", status: "denied" }],
      diagnostics: [{ kind: "execution-failure" }],
    });
  });

  it("applies the package settings and reports bad input as a diagnostic, not a failure of the call", async () => {
    const { codemode } = fake({ a: () => ({ status: "completed", text: "1" }) });
    const limited = parsed(
      await codemode.run(
        "o",
        { code: "for (let i = 0; i < 9; i++) await tools.a({})" },
        new AbortController().signal,
      ),
    );
    expect(limited.diagnostics[0]).toMatchObject({
      kind: "limit",
      message: expect.stringContaining("more than 5"),
    });
    expect(
      parsed(await codemode.run("o", { code: 5 }, new AbortController().signal)).diagnostics[0]
        ?.kind,
    ).toBe("invalid-input");
  });

  it("cancels the nested effect at the host when the call is stopped", async () => {
    const stop = new AbortController();
    const { codemode, seen } = fake({
      slow: () => (stop.abort(), { status: "completed", text: "1" }),
    });
    await codemode.run("o", { code: "await tools.slow({})" }, stop.signal);
    expect(seen.some((s) => s.method === "host.effect.cancel")).toBe(true);
  });

  it("shapes every outcome as the declared output, so the host accepts it", async () => {
    const declared = manifest.tools[0]?.outputSchema as unknown as ToolSchema;
    for (const outcome of [
      await run("return 1"),
      await run("throw new Error('x')"),
      await run("class A {}"),
      await run("console.log('a'); await tools.echo({ value: 1 }); return { a: [1, 2] }"),
      failure("limit", "z".repeat(5000), { line: 3, column: 4, tool: "t", hint: "h" }),
    ])
      expect(
        matchesToolSchema(declared, toOutput(outcome)),
        JSON.stringify(toOutput(outcome)),
      ).toBe(true);
  });

  it("bounds a diagnostic's text", () => {
    const out = toOutput(failure("limit", "x".repeat(2000), { hint: "h".repeat(2000) })) as {
      diagnostics: { message: string; hint: string }[];
    };
    expect(out.diagnostics[0]?.message).toHaveLength(1000);
    expect(out.diagnostics[0]?.hint).toHaveLength(600);
  });
});

const input = (instructions: string[]) =>
  ({ phase: "model.before_request" as const, instructions }) as never;
describe("the instruction hook", () => {
  it("adds the rules and catalog while the tool is part of the run, once", async () => {
    const { codemode } = fake({ add: () => ({ status: "completed", text: "1" }) });
    const replaced = (await codemode.instructions("o", input(["core"]))) as {
      status: string;
      value: { instructions: string[] };
    };
    expect(replaced.status).toBe("replaced");
    expect(replaced.value.instructions[0]).toBe("core");
    expect(replaced.value.instructions[1]).toContain(RULES);
    expect(replaced.value.instructions[1]).toContain("tools.add(input: { value?: number })");
    expect(await codemode.instructions("o", input(replaced.value.instructions))).toEqual({
      status: "unchanged",
    });
  });
  it("adds nothing when the tool is not part of the run", async () => {
    const { codemode } = fake({ add: () => ({ status: "completed", text: "1" }) }, false);
    expect(await codemode.instructions("o", input(["core"]))).toEqual({ status: "unchanged" });
  });
});
