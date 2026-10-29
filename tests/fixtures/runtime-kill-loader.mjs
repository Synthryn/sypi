// Pause only after real durable acknowledgements; SIGKILL, not a thrown fault, interrupts the owner.
export async function load(url, context, nextLoad) {
  if (!url.endsWith("/packages/runtime/src/storage/journal.ts")) return nextLoad(url, context);
  const original = `${url}?crash-original`;
  return {
    format: "module",
    shortCircuit: true,
    source: `
      export * from ${JSON.stringify(original)};
      import { openJournal as original } from ${JSON.stringify(original)};
      export async function openJournal(path) {
        const journal = await original(path);
        const pause = async (scope) => {
          const submission = await journal.readSubmission(scope);
          const approvals = await journal.readApprovals(scope);
          process.send({ event: 'boundary', scope, submission, approvals });
          await new Promise(() => {});
        };
        return {
          ...journal,
          async admit(input) {
            const result = await journal.admit(input);
            if (process.env.SYPI_KILL_BOUNDARY === 'admission' && input.scope.submissionId === 'crash')
              await pause(input.scope);
            return result;
          },
          async resolveApproval(input) {
            const result = await journal.resolveApproval(input);
            if (process.env.SYPI_KILL_BOUNDARY === 'approval' && input.decision === 'approved')
              await pause(input.scope);
            return result;
          },
          async recordResult(scope, effectId, outcome) {
            if (process.env.SYPI_KILL_BOUNDARY === 'result' && effectId === 'crash-command')
              await pause(scope);
            return journal.recordResult(scope, effectId, outcome);
          },
        };
      }
    `,
  };
}
