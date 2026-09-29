import { expect, it } from "vitest";
import { runDarwinPermissionProbe } from "./permission-probe.ts";

it.skipIf(process.platform !== "darwin")("denied operation has no external effect", () => {
  const report = runDarwinPermissionProbe();
  process.stdout.write(`permission-probe ${JSON.stringify(report)}\n`);
  if (report.status !== "measured") {
    throw new Error(`permission probe ${report.status}: ${JSON.stringify(report)}`);
  }

  expect(report).toMatchObject({
    status: "measured",
    capabilities: {
      filesystemWrites: "measured-restricted",
      filesystemReads: "unmeasured",
      processExecutionRestriction: "unmeasured",
      network: "unmeasured",
      credentials: "unmeasured",
      sessionIsolation: "unmeasured",
    },
    observations: {
      allowedControl: "allowed",
      directWrite: "denied",
      symlinkWrite: "denied",
      childStarted: true,
      childWrite: "denied",
      deniedBytesPreserved: true,
      childTargetAbsent: true,
    },
    cleanup: "complete",
  });
});
