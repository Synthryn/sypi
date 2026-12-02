import { describe, expect, it } from "vitest";
import type { ActionMirror } from "../../../../packages/runtime/src/acp/mirror.ts";
import type { ManagedFileToolPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { createAcpHost } from "../../../../packages/runtime/src/agent/acp-host.ts";

describe("the agent's file paths", () => {
  it("are never handed to the managed tools as meta addresses", async () => {
    const paths: string[] = [];
    const tools = {
      read: (call: { path: string }) => {
        paths.push(call.path);
        return Promise.resolve({ status: "completed", operation: "read", text: "", revision: "r" });
      },
      write: (call: { path: string }) => {
        paths.push(call.path);
        return Promise.resolve({ status: "completed" });
      },
    } as unknown as ManagedFileToolPort;
    const host = createAcpHost({
      cwd: "/work/project",
      executable: "agent",
      tools,
      commands: undefined,
      mirror: {} as ActionMirror,
    });
    await host.writeText({ path: "@jobs/x/stdin", content: "hi" });
    await host.writeText({ path: "/work/project/@out/y", content: "hi" });
    await host.readText({ path: "@out/y" });
    expect(paths).toEqual([
      "/work/project/@jobs/x/stdin",
      "/work/project/@out/y",
      "/work/project/@out/y",
    ]);
    await host.writeText({ path: "src/a.ts", content: "hi" });
    expect(paths.at(-1)).toBe("src/a.ts");
  });
});
