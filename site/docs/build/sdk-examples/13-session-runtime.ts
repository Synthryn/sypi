/**
 * Session runtime
 *
 * Use AgentSessionRuntime when you need to replace the active AgentSession,
 * for example for new-session, resume, fork, or import flows.
 *
 * The important pattern is: after the runtime replaces the active session,
 * rebind any session-local subscriptions and extension bindings to `runtime.session`.
 */

import {
  type CreateAgentSessionRuntimeFactory,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  getAgentDir,
  SessionManager,
} from "@synthryn/sypi-coding-agent";

const createRuntime: CreateAgentSessionRuntimeFactory = async ({
  cwd,
  sessionManager,
  sessionStartEvent,
}) => {
  const services = await createAgentSessionServices({ cwd });
  return {
    ...(await createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
    })),
    services,
    diagnostics: services.diagnostics,
  };
};
const runtime = await createAgentSessionRuntime(createRuntime, {
  cwd: process.cwd(),
  agentDir: getAgentDir(),
  sessionManager: SessionManager.create(process.cwd()),
});

let unsubscribe: (() => void) | undefined;

async function bindSession() {
  unsubscribe?.();
  const session = runtime.session;
  await session.bindExtensions({});
  unsubscribe = session.subscribe((event) => {
    if (event.type === "queue_update") {
      process.stdout.write(`Queued: ${event.steering.length + event.followUp.length}\n`);
    }
  });
  return session;
}

let session = await bindSession();
const originalSessionFile = session.sessionFile;
process.stdout.write(`Initial session: ${originalSessionFile}\n`);

await runtime.newSession();
session = await bindSession();
process.stdout.write(`After newSession(): ${session.sessionFile}\n`);

if (originalSessionFile) {
  await runtime.switchSession(originalSessionFile);
  session = await bindSession();
  process.stdout.write(`After switchSession(): ${session.sessionFile}\n`);
}

unsubscribe?.();
await runtime.dispose();
