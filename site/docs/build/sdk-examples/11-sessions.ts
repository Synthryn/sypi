/**
 * Session Management
 *
 * Control session persistence: in-memory, new file, continue, or open specific.
 */

import { createAgentSession, SessionManager } from "@synthryn/sypi-coding-agent";

// In-memory (no persistence)
const { session: inMemory } = await createAgentSession({
  sessionManager: SessionManager.inMemory(),
});
process.stdout.write(`In-memory session: ${inMemory.sessionFile ?? "(none)"}\n`);
inMemory.dispose();

// New persistent session
const { session: newSession } = await createAgentSession({
  sessionManager: SessionManager.create(process.cwd()),
});
process.stdout.write(`New session file: ${newSession.sessionFile}\n`);
newSession.dispose();

// Continue most recent session (or create new if none)
const { session: continued, modelFallbackMessage } = await createAgentSession({
  sessionManager: SessionManager.continueRecent(process.cwd()),
});
if (modelFallbackMessage) process.stdout.write(`Note: ${modelFallbackMessage}\n`);
process.stdout.write(`Continued session: ${continued.sessionFile}\n`);
continued.dispose();

// List and open specific session
const sessions = await SessionManager.list(process.cwd());
process.stdout.write(`\nFound ${sessions.length} sessions:\n`);
for (const info of sessions.slice(0, 3)) {
  process.stdout.write(`  ${info.id.slice(0, 8)}... - "${info.firstMessage.slice(0, 30)}..."\n`);
}

if (sessions.length > 0) {
  const { session: opened } = await createAgentSession({
    sessionManager: SessionManager.open(sessions[0].path),
  });
  process.stdout.write(`\nOpened: ${opened.sessionId}\n`);
  opened.dispose();
}

// Custom session directory (no cwd encoding)
// const customDir = "/path/to/my-sessions";
// const { session } = await createAgentSession({
//   sessionManager: SessionManager.create(process.cwd(), customDir),
// });
// SessionManager.list(process.cwd(), customDir);
// SessionManager.continueRecent(process.cwd(), customDir);
