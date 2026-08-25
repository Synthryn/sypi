/**
 * Settings Configuration
 *
 * Override settings using SettingsManager.
 */

import { createAgentSession, SessionManager, SettingsManager } from "@synthryn/sypi-coding-agent";

const cwd = process.cwd();

// Load current settings (merged global + project)
const settingsManagerFromDisk = SettingsManager.create(cwd);
process.stdout.write(
  `Current settings: ${JSON.stringify(settingsManagerFromDisk.getGlobalSettings(), null, 2)}\n`,
);

// Override specific settings
const settingsManager = SettingsManager.create(cwd);
settingsManager.applyOverrides({
  compaction: { enabled: false },
  retry: { enabled: true, maxRetries: 5, baseDelayMs: 1000 },
});

const { session: customSettingsSession } = await createAgentSession({
  settingsManager,
  sessionManager: SessionManager.inMemory(),
});
process.stdout.write("Session created with custom settings\n");
customSettingsSession.dispose();

// Setters update memory immediately and queue persistence writes.
// Call flush() when you need a durability boundary.
settingsManager.setDefaultThinkingLevel("low");
await settingsManager.flush();

// Surface settings I/O errors at the app layer.
const settingsErrors = settingsManager.drainErrors();
if (settingsErrors.length > 0) {
  for (const { scope, error } of settingsErrors) {
    process.stderr.write(`Warning (${scope} settings): ${error.message}\n`);
  }
}

// For testing without file I/O:
const inMemorySettings = SettingsManager.inMemory({
  compaction: { enabled: false },
  retry: { enabled: false },
});

const { session: testSession } = await createAgentSession({
  settingsManager: inMemorySettings,
  sessionManager: SessionManager.inMemory(),
});
process.stdout.write("Test session created with in-memory settings\n");
testSession.dispose();
