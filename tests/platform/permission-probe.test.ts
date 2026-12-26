import { expect, it } from "vitest";
import { systemHost } from "../../packages/runtime/src/commands/sandbox.ts";
import { runDarwinPermissionProbe, runSandboxReadProbe } from "./permission-probe.ts";

it.skipIf(process.platform !== "darwin")("denied operation has no external effect", () => {
  const report = runDarwinPermissionProbe();
  process.stdout.write(`permission-probe ${JSON.stringify(report)}\n`);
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

const sandboxTool =
  process.platform === "darwin" ? "sandbox-exec" : process.platform === "linux" ? "bwrap" : "";

it.skipIf(systemHost.tool(sandboxTool) === undefined)(
  "a command reads the runtime token and ssh keys only with the sandbox off",
  () => {
    const report = runSandboxReadProbe();
    process.stdout.write(`sandbox-read-probe ${JSON.stringify(report)}\n`);
    const kernelRefusal: unknown = expect.stringContaining("user namespaces");
    // Either the kernel refuses the sandbox and says why, or every reading below was measured.
    expect(report).toMatchObject(
      report.refusal === undefined
        ? {
            off: { runtimeToken: true, sshKey: true, seesHostProcess: true },
            // macOS `ps` is setuid, so Seatbelt stops it; on Linux the process list is the command's own.
            on: { runtimeToken: false, sshKey: false, seesHostProcess: false },
          }
        : { refusal: kernelRefusal },
    );
  },
);
