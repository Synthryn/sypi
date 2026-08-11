/**
 * Custom Model Selection
 *
 * Shows how to select a specific model and thinking level.
 */

import { getModel } from "@synthryn/sypi-ai/compat";
import { createAgentSession, ModelRuntime } from "@synthryn/sypi-coding-agent";

const modelRuntime = await ModelRuntime.create();

// Option 1: Find a specific built-in model by provider/id
const opus = getModel("anthropic", "claude-opus-4-5");
if (opus) {
  process.stdout.write(`Found model: ${opus.provider}/${opus.id}\n`);
}

// Option 2: Find model via registry (includes custom models from models.json)
const customModel = modelRuntime.getModel("my-provider", "my-model");
if (customModel) {
  process.stdout.write(`Found custom model: ${customModel.provider}/${customModel.id}\n`);
}

// Option 3: Pick from available models (have valid API keys)
const available = await modelRuntime.getAvailable();
process.stdout.write(
  `Available models: ${JSON.stringify(available.map((m) => `${m.provider}/${m.id}`))}\n`,
);

if (available.length > 0) {
  const { session } = await createAgentSession({
    model: available[0],
    thinkingLevel: "medium", // off, low, medium, high
    modelRuntime,
  });

  try {
    session.subscribe((event) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        process.stdout.write(event.assistantMessageEvent.delta);
      }
    });

    await session.prompt("Say hello in one sentence.");
    process.stdout.write("\n");
  } finally {
    session.dispose();
  }
}
