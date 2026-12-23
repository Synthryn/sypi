import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { start } from "../headless/harness.ts";
import { editor, init, words } from "./editor.ts";
import { eventually } from "../../../helpers/eventually.ts";

async function withMode<T>(
  mode: "remote" | "all",
  body: (config: string, root: string) => Promise<T>,
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-acp-mcp-"));
  try {
    const config = join(root, "config.toml");
    writeFileSync(config, `[acp]\nmcpPassthrough = "${mode}"\n`);
    return await body(config, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("a held command approval does not hold up the session/new reply", async () => {
  await withMode("all", async (config, root) => {
    const runtime = await start();
    let answer: ((value: unknown) => void) | undefined;
    const held = new Promise<unknown>((resolve) => (answer = resolve));
    const e = await editor(runtime, {
      args: ["--config-file", config],
      env: { SYPI_HOME: root },
      permission: () => held,
    });
    await init(e);
    // The approval is still unanswered, so a reply that waited for it would never come.
    await e.call("session/new", {
      cwd: e.workspace(),
      mcpServers: [{ name: "fs", command: "/bin/server", args: [], env: [] }],
    });
    await eventually(() => expect(e.permissions).toHaveLength(1));
    answer?.({ outcome: { outcome: "selected", optionId: "deny" } });
    await eventually(() => expect(e.text()).toContain("you refused its command"));
    await e.close();
  });
}, 30_000);

it("a server that fails to attach after the reply becomes a notice in the session", async () => {
  await withMode("remote", async (config, root) => {
    const runtime = await start();
    const e = await editor(runtime, { args: ["--config-file", config], env: { SYPI_HOME: root } });
    await init(e);
    await e.call("session/new", {
      cwd: e.workspace(),
      mcpServers: [{ type: "http", name: "dead", url: "http://127.0.0.1:1/", headers: [] }],
    });
    await eventually(() => expect(e.text()).toContain('MCP server "dead" was not connected'));
    await e.close();
  });
}, 30_000);

it("two session/new calls back to back both get their editor servers attached", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withMode("remote", async (config, root) => {
      const runtime = await start();
      const e = await editor(runtime, {
        args: ["--config-file", config],
        env: { SYPI_HOME: root },
      });
      await init(e);
      const servers = [{ type: "sse", name: "late", url: fixture.endpoint, headers: [] }];
      // The second request leaves the moment the first reply arrives.
      const first = await e.call<{ sessionId: string }>("session/new", {
        cwd: e.workspace(),
        mcpServers: servers,
      });
      const second = await e.call<{ sessionId: string }>("session/new", {
        cwd: e.workspace(),
        mcpServers: servers,
      });
      expect(first.sessionId).not.toBe(second.sessionId);
      await eventually(() => expect(fixture.streams).toBe(2));
      expect(e.text()).not.toContain("not connected");
      await e.close();
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("a fresh connection that session/loads the session the window shows gets its servers attached", async () => {
  await withMode("remote", async (config, root) => {
    const runtime = await start();
    const args = ["--config-file", config];
    const first = await editor(runtime, { args, env: { SYPI_HOME: root } });
    await init(first);
    const { sessionId } = await first.call<{ sessionId: string }>("session/new", {
      cwd: first.workspace(),
      mcpServers: [],
    });
    await first.call("session/prompt", { sessionId, prompt: words("hello") }); // listed once it has text
    const second = await editor(runtime, { args, env: { SYPI_HOME: root } });
    await init(second);
    await second.call("session/load", {
      sessionId,
      cwd: second.workspace(),
      mcpServers: [{ type: "http", name: "dead", url: "http://127.0.0.1:1/", headers: [] }],
    });
    await eventually(() => expect(second.text()).toContain('MCP server "dead" was not connected'));
    await second.close();
    await first.close();
  });
}, 30_000);
