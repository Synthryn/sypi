// Run one prompt against a runtime this program starts, print the reply as it streams, and deny
// every approval. From an installed package: node embed-prompt.mjs <workspace-dir> "<prompt>"
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSession } from "@synthryn/sypi/sdk/embed";

const out = (...parts) => process.stdout.write(`${parts.join(" ")}\n`);
const [workspaceDirectory, prompt = "Summarize this project."] = process.argv.slice(2);
const stateDirectory = mkdtempSync(join(tmpdir(), "sypi-embed-"));
const session = await startSession({ stateDirectory, workspaceDirectory });
try {
  const run = await session.prompt(prompt);
  for await (const event of run.events) {
    if (event.type === "text") out(event.text);
    if (event.type === "approval.requested")
      await session.answerApproval(event.approval.id, "deny");
  }
  out("status:", (await run.result).status);
} finally {
  await session.dispose();
  rmSync(stateDirectory, { recursive: true, force: true });
}
