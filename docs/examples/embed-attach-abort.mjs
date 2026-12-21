// Attach to a runtime that is already serving, ask for approval-gated work, and stop the run when it
// takes longer than five seconds. node embed-attach-abort.mjs <socket-path> <runtime-user.token> "<prompt>"
import { attachSession, SypiSdkError } from "@synthryn/sypi/sdk/embed";

const out = (...parts) => process.stdout.write(`${parts.join(" ")}\n`);
const [socketPath, credentialPath, prompt] = process.argv.slice(2);
const session = await attachSession({ socketPath, credentialPath });
try {
  const run = await session.prompt(prompt);
  const timer = setTimeout(() => void run.abort(), 5_000);
  for await (const event of run.events) {
    if (event.type === "approval.requested") {
      out("approval:", JSON.stringify(event.approval));
      await session.answerApproval(event.approval.id, "allow");
    }
  }
  clearTimeout(timer);
  out("status:", (await run.result).status);
} catch (error) {
  if (!(error instanceof SypiSdkError)) throw error;
  process.stderr.write(`${error.code}: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  await session.dispose(); // closes this client only; the runtime keeps serving
}
