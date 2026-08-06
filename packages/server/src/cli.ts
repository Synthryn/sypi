#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { cwd } from "node:process";
import { parseRpcCommand } from "@synthryn/sypi-coding-agent";
import { getSocketPath } from "./config.ts";
import { sendIpcRequest } from "./ipc/client.ts";
import { encodeMessage, parseRpcStreamLine } from "./ipc/protocol.ts";
import { serve } from "./serve.ts";

const packageJson = JSON.parse(
  readFileSync(join(import.meta.dirname, "../package.json"), "utf-8"),
) as {
  version: string;
};

function printHelp(): void {
  process.stdout.write(
    `sypi-server v${packageJson.version}\n\nusage:\n  sypi-server serve\n  sypi-server list\n  sypi-server spawn [--cwd <path>] [--label <label>]\n  sypi-server status <instance-id>\n  sypi-server stop <instance-id>\n  sypi-server rpc <instance-id> <json-command>\n  sypi-server rpc-stream <instance-id>\n  sypi-server --help\n  sypi-server --version\n\nRPC stream stdin expects JSONL RpcCommand or extension_ui_response messages.\n`,
  );
}

function printResponse(response: unknown): void {
  process.stdout.write(`${JSON.stringify(response, null, 2)}\n`);
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1 || index + 1 >= args.length) {
    return undefined;
  }
  return args[index + 1];
}

async function rpcStream(instanceId: string): Promise<void> {
  const socket = createConnection(getSocketPath());
  let stdinBuffer = "";
  process.stdin.setEncoding("utf8");

  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => {
      socket.write(encodeMessage({ type: "rpc_stream", instanceId }));
      resolve();
    });
    socket.once("error", reject);
  });

  socket.on("data", (chunk: Buffer | string) => {
    process.stdout.write(chunk.toString());
  });
  process.stderr.write(
    `connected to rpc stream ${instanceId}; send JSONL RpcCommand or extension_ui_response on stdin\n`,
  );
  socket.on("error", (error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
  socket.on("end", () => {
    process.exit(0);
  });
  process.stdin.on("data", (chunk: string) => {
    stdinBuffer += chunk;
    while (true) {
      const newlineIndex = stdinBuffer.indexOf("\n");
      if (newlineIndex === -1) {
        return;
      }
      const line = stdinBuffer.slice(0, newlineIndex).trim();
      stdinBuffer = stdinBuffer.slice(newlineIndex + 1);
      if (!line) {
        continue;
      }
      const parsed = parseRpcStreamLine(line);
      if (!parsed.ok) {
        process.stderr.write(`${parsed.error}; skipping line\n`);
        continue;
      }
      socket.write(encodeMessage(parsed.message));
    }
  });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    printHelp();
    process.exit(0);
  }

  if (args[0] === "--version" || args[0] === "-v") {
    process.stdout.write(`${packageJson.version}\n`);
    process.exit(0);
  }

  if (args[0] === "serve") {
    await serve();
    return;
  }

  if (args[0] === "list") {
    printResponse(await sendIpcRequest({ type: "list" }));
    return;
  }

  if (args[0] === "spawn") {
    const spawnCwd = getFlagValue(args, "--cwd") ?? cwd();
    const label = getFlagValue(args, "--label");
    printResponse(await sendIpcRequest({ type: "spawn", cwd: spawnCwd, label }));
    return;
  }

  if (args[0] === "status") {
    const instanceId = args[1];
    if (!instanceId) {
      process.stderr.write("usage: sypi-server status <instance-id>\n");
      process.exit(1);
    }
    printResponse(await sendIpcRequest({ type: "status", instanceId }));
    return;
  }

  if (args[0] === "stop") {
    const instanceId = args[1];
    if (!instanceId) {
      process.stderr.write("usage: sypi-server stop <instance-id>\n");
      process.exit(1);
    }
    printResponse(await sendIpcRequest({ type: "stop", instanceId }));
    return;
  }

  if (args[0] === "rpc") {
    const instanceId = args[1];
    const commandJson = args[2];
    if (!instanceId || !commandJson) {
      process.stderr.write("usage: sypi-server rpc <instance-id> <json-command>\n");
      process.exit(1);
    }
    let commandValue: unknown;
    try {
      commandValue = JSON.parse(commandJson);
    } catch (error) {
      process.stderr.write(
        `rpc: command is not valid JSON: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exit(1);
    }
    const command = parseRpcCommand(commandValue);
    if (!command.ok) {
      process.stderr.write(`rpc: ${command.error}\n`);
      process.exit(1);
    }
    printResponse(await sendIpcRequest({ type: "rpc", instanceId, command: command.command }));
    return;
  }

  if (args[0] === "rpc-stream") {
    const instanceId = args[1];
    if (!instanceId) {
      process.stderr.write("usage: sypi-server rpc-stream <instance-id>\n");
      process.exit(1);
    }
    await rpcStream(instanceId);
    return;
  }

  process.stderr.write(`unknown command: ${args[0]}\n`);
  printHelp();
  process.exit(1);
}

await main();
