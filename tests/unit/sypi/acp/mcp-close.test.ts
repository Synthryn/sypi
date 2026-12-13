import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { start } from "../headless/harness.ts";
import { editor, init } from "./editor.ts";

// `session/close` ends the session's servers on the runtime now, and what the person approved with them.

async function withMode<T>(
  mode: "remote" | "all",
  body: (args: string[], root: string) => Promise<T>,
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-acp-close-"));
  try {
    const config = join(root, "config.toml");
    writeFileSync(config, `[acp]\nmcpPassthrough = "${mode}"\n`);
    return await body(["--config-file", config], root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("session/close disconnects the session's servers from the runtime while the editor stays connected", async () => {
  const fixture = await httpRevisionFixture("2024-11-05");
  try {
    await withMode("remote", async (args, root) => {
      const e = await editor(await start(), { args, env: { SYPI_HOME: root } });
      await init(e);
      const { sessionId } = await e.call<{ sessionId: string }>("session/new", {
        cwd: e.workspace(),
        mcpServers: [{ type: "sse", name: "docs", url: fixture.endpoint, headers: [] }],
      });
      await vi.waitFor(() => expect(fixture.streams).toBe(1));
      await e.call("session/close", { sessionId });
      await vi.waitFor(() => expect(fixture.streams).toBe(0));
      await e.close();
    });
  } finally {
    await fixture.close();
  }
}, 30_000);

it("a closed session asks again before it starts the same stdio command", async () => {
  await withMode("all", async (args, root) => {
    const e = await editor(await start(), {
      args,
      env: { SYPI_HOME: root },
      permission: () => ({ outcome: { outcome: "selected", optionId: "once" } }),
    });
    await init(e);
    const stdio = { name: "local", command: "/bin/does-not-exist", args: [], env: [] };
    const asked = () =>
      e.permissions.filter((request) =>
        JSON.stringify(request).includes('"toolCallId":"mcp-launch-local"'),
      ).length;
    const { sessionId } = await e.call<{ sessionId: string }>("session/new", {
      cwd: e.workspace(),
      mcpServers: [stdio],
    });
    await vi.waitFor(() => expect(asked()).toBe(1));
    await e.call("session/close", { sessionId });
    await e.call("session/load", { sessionId, cwd: e.workspace(), mcpServers: [stdio] });
    await vi.waitFor(() => expect(asked()).toBe(2));
    await e.close();
  });
}, 30_000);
