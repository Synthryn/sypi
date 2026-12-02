import { describe, expect, it } from "vitest";
import { workspaceDirectories } from "../../../../apps/sypi/src/runtime/directories-control.ts";

describe("workspaceDirectories", () => {
  it("asks the runtime one change at a time and passes its answer through", async () => {
    const calls: string[] = [];
    let running = 0;
    const control = workspaceDirectories({
      workspaceDirectories: async (action, path) => {
        expect(++running).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 1));
        running--;
        calls.push(`${action}:${path ?? ""}`);
        return action === "remove"
          ? { ok: false, reason: `${path} was not added` }
          : { ok: true, directories: path === undefined ? [] : [path], warnings: [] };
      },
    });
    const results = await Promise.all([control.add("/a"), control.list(), control.remove("/b")]);
    expect(calls).toEqual(["add:/a", "list:", "remove:/b"]);
    expect(results).toEqual([
      { ok: true, directories: ["/a"], warnings: [] },
      { ok: true, directories: [], warnings: [] },
      { ok: false, reason: "/b was not added" },
    ]);
  });

  it("reports a runtime failure as a refusal", async () => {
    const control = workspaceDirectories({
      workspaceDirectories: () => Promise.reject(new Error("runtime gone")),
    });
    await expect(control.list()).resolves.toEqual({ ok: false, reason: "runtime gone" });
  });
});
