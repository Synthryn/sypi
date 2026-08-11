/**
 * API Keys and OAuth
 *
 * Configure provider auth through ModelRuntime.
 */

import { createAgentSession, ModelRuntime, SessionManager } from "@synthryn/sypi-coding-agent";

const modelRuntime = await ModelRuntime.create();
const { session: defaultAuthSession } = await createAgentSession({
  sessionManager: SessionManager.inMemory(),
  modelRuntime,
});
process.stdout.write("Session with default model runtime\n");
defaultAuthSession.dispose();

const customRuntime = await ModelRuntime.create({
  authPath: "/tmp/my-app/auth.json",
  modelsPath: "/tmp/my-app/models.json",
});
const { session: customAuthSession } = await createAgentSession({
  sessionManager: SessionManager.inMemory(),
  modelRuntime: customRuntime,
});
process.stdout.write("Session with custom auth and models locations\n");
customAuthSession.dispose();

await modelRuntime.setRuntimeApiKey("anthropic", "sk-my-temp-key");
const { session: runtimeKeySession } = await createAgentSession({
  sessionManager: SessionManager.inMemory(),
  modelRuntime,
});
process.stdout.write("Session with runtime API key override\n");
runtimeKeySession.dispose();
