import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { sse, start, toolCall } from "../headless/harness.ts";
import { editor, init, words, type Permission } from "./editor.ts";

// The reference server as published, pinned by scripts/mcp-peers/pnpm-lock.yaml.
const everything = fileURLToPath(
  new URL(
    "../../../../scripts/mcp-peers/node_modules/@modelcontextprotocol/server-everything/dist/index.js",
    import.meta.url,
  ),
);
const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-acp-peers-"));
const config = join(root, "config.toml");
let http: ChildProcess;
let url: string;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  await new Promise((resolve) => probe.close(resolve));
  return address.port;
}

beforeAll(async () => {
  writeFileSync(config, '[acp]\nmcpPassthrough = "all"\n');
  const port = await freePort();
  http = spawn(process.execPath, [everything, "streamableHttp"], {
    env: { PATH: process.env["PATH"], PORT: String(port) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  url = `http://127.0.0.1:${port}/mcp`;
  await new Promise<void>((resolve, reject) => {
    let said = "";
    http.stderr?.on("data", (chunk: Buffer) => {
      said += chunk.toString();
      if (/listening/iu.test(said)) resolve();
    });
    http.once("exit", () => reject(new Error(`the server did not start:\n${said}`)));
  });
});
afterAll(() => {
  http.kill();
  rmSync(root, { recursive: true, force: true });
});

const allow: Permission = (request) => {
  const options = request["options"] as { optionId: string }[];
  return { outcome: { outcome: "selected", optionId: options[0]?.optionId } };
};

/** One prompt in which the model calls `tool` once. Returns what the server answered it. */
async function call(
  server: Record<string, unknown>,
  tool: string,
  args: Record<string, unknown>,
): Promise<string> {
  let result: string | undefined;
  const runtime = await start({
    fetcher: async (body) => {
      const { messages, tools } = JSON.parse(body) as {
        messages: { role: string; content: unknown }[];
        tools?: { function: { name: string } }[];
      };
      const answered = messages.find((message) => message.role === "tool");
      if (answered !== undefined) {
        result = JSON.stringify(answered.content);
        return sse({ content: "done" }, "stop");
      }
      const name = tools?.find((entry) => entry.function.name.includes(tool))?.function.name;
      return name === undefined
        ? sse({ content: `no tool ${tool}` }, "stop")
        : toolCall(name, args, "call_1");
    },
  });
  const e = await editor(runtime, {
    args: ["--config-file", config],
    env: { SYPI_HOME: root },
    permission: allow,
  });
  await init(e);
  const { sessionId } = await e.call<{ sessionId: string }>("session/new", {
    cwd: e.workspace(),
    mcpServers: [server],
  });
  await expect(e.call("session/prompt", { sessionId, prompt: words("go") })).resolves.toEqual({
    stopReason: "end_turn",
  });
  await e.close();
  if (result === undefined) throw new Error(`the model got no result; it said: ${e.text()}`);
  return result;
}

const transports = {
  stdio: () => ({ name: "docs", command: process.execPath, args: [everything, "stdio"], env: [] }),
  http: () => ({ type: "http", name: "docs", url, headers: [] }),
};

for (const [transport, server] of Object.entries(transports)) {
  it(`${transport}: a tool of the published server answers the model`, async () => {
    await expect(call(server(), "echo", { message: "over the editor" })).resolves.toContain(
      "Echo: over the editor",
    );
  });

  it(`${transport}: the server's error reaches the model`, async () => {
    await expect(
      call(server(), "gzip-file-as-r", { data: "ftp://example.com/x" }),
    ).resolves.toContain("ftp");
  });
}
