import { describe, expect, it, vi } from "vitest";
import type * as Journal from "../../../../packages/runtime/src/storage/journal.ts";
import {
  pluginToolLabel,
  retainedCall,
} from "../../../../packages/runtime/src/sessions/retained-call.ts";

vi.mock("../../../../packages/runtime/src/storage/journal.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof Journal>()),
  matchesJournalOperation: () => true,
}));

const describeOriginal = (value: unknown) =>
  retainedCall(
    { retainedOriginal: () => undefined } as never,
    { value, effect: {}, scope: {}, profileId: "p", root: "/w", policy: {} } as never,
  );

describe("a package tool's card label", () => {
  it("names the package and the tool", () => {
    expect(pluginToolLabel("ssh-hosts", "ssh.exec")).toBe("ssh-hosts.ssh.exec");
  });

  it("does not repeat the package when the tool id already starts with it", () => {
    expect(pluginToolLabel("git", "git.status")).toBe("git.status");
    expect(pluginToolLabel("git", "git.pr.list")).toBe("git.pr.list");
  });

  it("keeps a package that only shares a prefix with the tool", () => {
    expect(pluginToolLabel("git", "github.status")).toBe("git.github.status");
  });
});

describe("a built-in search or write call a client lists", () => {
  it("names a workspace search with its request and its bounded matches", () => {
    const matches = Array.from({ length: 300 }, (_, at) => ({ path: `f${at}.ts`, offset: at }));
    const call = describeOriginal({
      operation: {
        kind: "managed-workspace-search",
        request: { callId: "c1", query: "greeting", excludes: [], maxFiles: 9 },
      },
      result: { status: "completed", operation: "workspace-search", matches, truncated: false },
    });
    expect(call?.tool).toBe("workspace_search");
    expect(call?.input).toEqual({ query: "greeting", excludes: [], maxFiles: 9 });
    const output = JSON.parse(call?.output ?? "{}") as { matches: unknown[] };
    expect(output.matches).toHaveLength(200);
  });

  it("keeps a file search's path and query, and a write's path and mode, without a result", () => {
    expect(
      describeOriginal({ operation: { kind: "managed-file-search", path: "a.ts", query: "x" } }),
    ).toEqual({ tool: "search", input: { path: "a.ts", query: "x" } });
    expect(
      describeOriginal({ operation: { kind: "managed-file-write", path: "n.md", mode: "create" } }),
    ).toEqual({ tool: "write", input: { path: "n.md", mode: "create" } });
  });

  it("returns the text a write left in the file while its original lives", () => {
    expect(
      describeOriginal({
        operation: { kind: "managed-file-write", path: "n.md", mode: "create" },
        result: { status: "completed", operation: "write", content: "hello" },
      }),
    ).toEqual({ tool: "write", input: { path: "n.md", mode: "create", content: "hello" } });
  });
});

describe("an address write whose stored original has expired", () => {
  const write = { kind: "address-write", address: "@reply", reply: "Thanks, done." };
  it("still shows the reply, without output", () => {
    expect(describeOriginal({ operation: write, result: { status: "expired" } })).toEqual({
      tool: "write",
      input: { path: "@reply", content: "Thanks, done." },
    });
  });
  it("shows the output while the original lives", () => {
    expect(
      describeOriginal({ operation: write, result: { operation: "address-write", text: "ok" } }),
    ).toEqual({
      tool: "write",
      input: { path: "@reply", content: "Thanks, done." },
      output: '"ok"',
    });
  });
});

describe("an address read the runtime refused", () => {
  const read = { kind: "address-read", address: "@git/diff" };
  it("names the read and says why it was refused", () => {
    expect(
      describeOriginal({
        operation: read,
        result: { status: "rejected", reason: "@git needs a read grant" },
      }),
    ).toEqual({
      tool: "read",
      input: { path: "@git/diff" },
      output: "@git needs a read grant",
      reason: "@git needs a read grant",
    });
  });
  it("keeps showing the text of a read that went through", () => {
    expect(
      describeOriginal({ operation: read, result: { status: "completed", text: "diff" } }),
    ).toEqual({ tool: "read", input: { path: "@git/diff" }, output: '"diff"' });
  });
});

const operation = (tool: string, target: string) => ({
  kind: "provider-action",
  tool,
  target,
  title: "title",
  executedBy: "Google Antigravity",
});

describe("an action a provider's own agent ran by itself", () => {
  it("draws an edit as an edit card with its diff and who ran it", () => {
    const diff = "--- a.ts\n+++ a.ts\n@@ -1,1 +1,1 @@\n-one\n+two";
    expect(
      describeOriginal({
        operation: operation("edit", "a.ts"),
        result: { status: "completed", operation: "provider-action", diff, added: 1, removed: 1 },
      }),
    ).toEqual({
      tool: "edit",
      input: { path: "a.ts", diff, executedBy: "Google Antigravity" },
      output: "a.ts · +1 / -1 · collapsed diff",
    });
  });

  it("draws a command as a command card with its output and exit code", () => {
    expect(
      describeOriginal({
        operation: operation("command", "npm test"),
        result: { status: "completed", operation: "provider-action", output: "ok", exitCode: 0 },
      }),
    ).toEqual({
      tool: "command",
      input: { command: "npm test", executedBy: "Google Antigravity" },
      output: "ok",
      exitCode: 0,
    });
  });

  it("says why a stopped or failed action did not complete", () => {
    expect(
      describeOriginal({
        operation: operation("command", "sleep 9"),
        result: { status: "failed", operation: "provider-action" },
      }),
    ).toMatchObject({ tool: "command", reason: "failed" });
  });
});
