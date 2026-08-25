import { dirname, join } from "node:path";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";
import { RpcClient } from "../src/modes/rpc/rpc-client.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));

function writeLine(message = ""): void {
  process.stdout.write(`${message}\n`);
}

/**
 * Interactive example of using coding-agent via RpcClient.
 * Usage: npx tsx test/rpc-example.ts
 */

async function main() {
  const client = new RpcClient({
    cliPath: join(currentDir, "../dist/cli.js"),
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    args: ["--no-session"],
  });

  // Stream events to console
  client.onEvent((event) => {
    if (event.type === "message_update") {
      const { assistantMessageEvent } = event;
      if (
        assistantMessageEvent.type === "text_delta" ||
        assistantMessageEvent.type === "thinking_delta"
      ) {
        process.stdout.write(assistantMessageEvent.delta);
      }
    }

    if (event.type === "tool_execution_start") {
      writeLine(`\n[Tool: ${event.toolName}]`);
    }

    if (event.type === "tool_execution_end") {
      writeLine(`[Result: ${JSON.stringify(event.result).slice(0, 200)}...]\n`);
    }
  });

  await client.start();

  const state = await client.getState();
  writeLine(`Model: ${state.model?.provider}/${state.model?.id}`);
  writeLine(`Thinking: ${state.thinkingLevel ?? "off"}\n`);

  // Handle user input
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });

  let isWaiting = false;

  const prompt = () => {
    if (!isWaiting) process.stdout.write("You: ");
  };

  rl.on("line", (line) => {
    void handleLine(line);
  });
  async function handleLine(line: string): Promise<void> {
    if (isWaiting) return;
    if (line.trim() === "exit") {
      await client.stop();
      process.exit(0);
    }

    isWaiting = true;
    try {
      await client.promptAndWait(line);
      writeLine();
    } catch (error: unknown) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    } finally {
      isWaiting = false;
      prompt();
    }
  }

  rl.on("SIGINT", () => {
    if (isWaiting) {
      writeLine("\n[Aborting...]");
      void client.abort();
    } else {
      void client.stop();
      process.exit(0);
    }
  });

  writeLine("Interactive RPC example. Type 'exit' to quit.\n");
  prompt();
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
